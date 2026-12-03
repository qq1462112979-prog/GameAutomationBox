# -*- coding: utf-8 -*-
"""
Issue #3 单元测试与接口冒烟测试：
- 通用配置读写引擎 (JSON / YAML / INI + 路径防穿越 + 语法校验)
- 多实例与任务序列声明式探测与外科手术式写回 (ZZZAuto _group.yml & 旧版双数组 / MaaFgo mxu-MaaFgo.json)
- 运行前配置快照备份、异常自愈与保证还原闭环
- FastAPI 路由端到端验证
"""

import configparser
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import yaml
from fastapi.testclient import TestClient

from gab.adapters.config_engine import (
    apply_task_sequence_update,
    probe_config_files,
    probe_task_sequence,
    read_config_file_slot,
    resolve_safe_tool_path,
    write_config_file_slot,
)
from gab.adapters.registry import adapter_registry
from gab.api.server import app
from gab.core.config import config_manager
from gab.core.models import ToolConfig
from gab.services.config_snapshot import ConfigSnapshotService
from gab.services.runner import runner_service


class TestConfigEngineAndSchemas(unittest.TestCase):
    def setUp(self):
        adapter_registry.reload()

    def test_resolve_safe_tool_path_blocks_traversal(self):
        with tempfile.TemporaryDirectory() as tmp:
            ok_p = resolve_safe_tool_path(tmp, "config/one_dragon.yml")
            self.assertTrue(os.path.normcase(ok_p).startswith(os.path.normcase(os.path.realpath(tmp))))
            with self.assertRaises(ValueError):
                resolve_safe_tool_path(tmp, "../secret.txt")
            with self.assertRaises(ValueError):
                resolve_safe_tool_path(tmp, os.path.join(tmp, "abs.json"))

    def test_zzzauto_index_file_and_legacy_fallback(self):
        ad = adapter_registry.get_adapter("zzzauto")
        with tempfile.TemporaryDirectory() as tmp:
            cfg_dir = Path(tmp) / "config"
            grp_dir = cfg_dir / "01" / "one_dragon"
            grp_dir.mkdir(parents=True)
            (cfg_dir / "02" / "one_dragon").mkdir(parents=True)

            (cfg_dir / "one_dragon.yml").write_text(
                yaml.safe_dump(
                    {
                        "instance_list": [
                            {"idx": 1, "name": "主号", "active": True, "active_in_od": True},
                            {"idx": 2, "name": "小号", "active": False, "active_in_od": True},
                        ],
                        "after_done": "关闭游戏",
                    },
                    allow_unicode=True,
                    sort_keys=False,
                ),
                encoding="utf-8",
            )
            (grp_dir / "_group.yml").write_text(
                yaml.safe_dump(
                    {
                        "app_list": [
                            {"app_id": "daily_signin", "enabled": True},
                            {"app_id": "coffee", "enabled": False},
                            {"app_id": "charge_plan", "enabled": True},
                        ]
                    },
                    allow_unicode=True,
                    sort_keys=False,
                ),
                encoding="utf-8",
            )
            (cfg_dir / "02" / "one_dragon" / "_group.yml").write_text(
                yaml.safe_dump(
                    {"app_list": [{"app_id": "email", "enabled": True}]},
                    allow_unicode=True,
                ),
                encoding="utf-8",
            )

            seq = probe_task_sequence(ad.spec, tmp)
            self.assertTrue(seq["found"])
            self.assertEqual(seq["sequence_key"], "one_dragon_group")
            self.assertEqual(seq["instance_id"], "1")
            self.assertEqual(len(seq["instances"]), 2)
            self.assertEqual([t["label"] for t in seq["tasks"]], ["每日签到", "咖啡店", "体力刷本"])
            self.assertEqual([t["enabled"] for t in seq["tasks"]], [True, False, True])

            # 重排并切换开关写回
            upd = apply_task_sequence_update(
                ad.spec,
                tmp,
                tasks_payload=[
                    {"id": "charge_plan", "enabled": False},
                    {"id": "coffee", "enabled": True},
                    {"id": "daily_signin", "enabled": True},
                ],
                instance_id="1",
            )
            self.assertTrue(upd["success"])
            reloaded = yaml.safe_load((grp_dir / "_group.yml").read_text(encoding="utf-8"))
            self.assertEqual(
                reloaded["app_list"],
                [
                    {"app_id": "charge_plan", "enabled": False},
                    {"app_id": "coffee", "enabled": True},
                    {"app_id": "daily_signin", "enabled": True},
                ],
            )

            # 验证旧版 one_dragon_app.yml 双数组兼容回退
            (grp_dir / "_group.yml").unlink()
            (cfg_dir / "01" / "one_dragon_app.yml").write_text(
                yaml.safe_dump(
                    {
                        "app_order": ["daily_signin", "coffee", "charge_plan"],
                        "app_run_list": ["daily_signin", "charge_plan"],
                    },
                    allow_unicode=True,
                ),
                encoding="utf-8",
            )
            legacy_seq = probe_task_sequence(ad.spec, tmp, instance_id="1")
            self.assertTrue(legacy_seq["found"])
            self.assertEqual(legacy_seq["sequence_key"], "one_dragon_app_legacy")
            self.assertEqual([t["enabled"] for t in legacy_seq["tasks"]], [True, False, True])

            upd_legacy = apply_task_sequence_update(
                ad.spec,
                tmp,
                tasks_payload=[
                    {"id": "coffee", "enabled": True},
                    {"id": "daily_signin", "enabled": False},
                ],
                instance_id="1",
                sequence_key="one_dragon_app_legacy",
            )
            self.assertTrue(upd_legacy["success"])
            legacy_raw = yaml.safe_load((cfg_dir / "01" / "one_dragon_app.yml").read_text(encoding="utf-8"))
            self.assertEqual(legacy_raw["app_order"], ["coffee", "daily_signin", "charge_plan"])
            self.assertEqual(legacy_raw["app_run_list"], ["coffee", "charge_plan"])

    def test_maafgo_embedded_list_and_surgical_update(self):
        ad = adapter_registry.get_adapter("maafgo")
        with tempfile.TemporaryDirectory() as tmp:
            cfg_dir = Path(tmp) / "config"
            preset_dir = Path(tmp) / "tasks" / "preset"
            cfg_dir.mkdir(parents=True)
            preset_dir.mkdir(parents=True)

            (preset_dir / "default.json").write_text(
                json.dumps(
                    {
                        "task": [
                            {"name": "__MXU_KILLPROC__", "label": "⛔ 结束进程"},
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            mxu_payload = {
                "version": "1.0",
                "instances": [
                    {
                        "id": "inst_a",
                        "name": "清日常",
                        "controllerName": "安卓设备",
                        "savedDevice": {"adbDeviceAddress": "emulator-5554"},
                        "tasks": [
                            {
                                "id": "t1",
                                "taskName": "登录",
                                "enabled": True,
                                "enabledByController": {"安卓设备": True},
                                "optionValues": {"包名": {"caseName": "B服", "type": "select"}},
                            },
                            {
                                "id": "t2",
                                "taskName": "__MXU_KILLPROC__",
                                "enabled": False,
                                "enabledByController": {"安卓设备": False},
                                "optionValues": {},
                            },
                        ],
                    },
                    {
                        "id": "inst_b",
                        "name": "配置 1",
                        "controllerName": "安卓设备",
                        "tasks": [
                            {"id": "t3", "taskName": "种树", "enabled": True, "enabledByController": {"安卓设备": True}}
                        ],
                    },
                ],
                "settings": {"autoStartInstanceId": "inst_a", "webServerPort": 12701},
                "lastActiveInstanceId": "inst_b",
            }
            mxu_file = cfg_dir / "mxu-MaaFgo.json"
            mxu_file.write_text(json.dumps(mxu_payload, ensure_ascii=False, indent=2), encoding="utf-8")

            seq = probe_task_sequence(ad.spec, tmp)
            self.assertTrue(seq["found"])
            self.assertEqual(seq["instance_id"], "inst_a")
            self.assertEqual([t["label"] for t in seq["tasks"]], ["登录", "⛔ 结束进程"])
            self.assertIn("包名: B服", seq["tasks"][0]["meta"])

            # 对 inst_b 做局部切换并设为激活，验证不丢失 inst_a 与 optionValues / savedDevice / settings
            upd = apply_task_sequence_update(
                ad.spec,
                tmp,
                tasks_payload=[{"id": "t3", "enabled": False}],
                instance_id="inst_b",
                set_active=True,
            )
            self.assertTrue(upd["success"])
            after = json.loads(mxu_file.read_text(encoding="utf-8"))
            self.assertEqual(after["settings"]["autoStartInstanceId"], "inst_b")
            self.assertEqual(after["settings"]["webServerPort"], 12701)
            self.assertEqual(after["instances"][0]["savedDevice"]["adbDeviceAddress"], "emulator-5554")
            self.assertEqual(after["instances"][0]["tasks"][0]["optionValues"]["包名"]["caseName"], "B服")
            self.assertFalse(after["instances"][1]["tasks"][0]["enabled"])
            self.assertFalse(after["instances"][1]["tasks"][0]["enabledByController"]["安卓设备"])

    def test_ini_slot_read_validate_and_write(self):
        ad = adapter_registry.get_adapter("generic")
        spec_copy = ad.spec.model_copy(deep=True)
        from gab.adapters.schema import AdapterConfigFileSpec

        spec_copy.config_schema.supports_schema_edit = True
        spec_copy.config_schema.config_files = [
            AdapterConfigFileSpec(key="my_ini", label="INI配置", path="settings.ini", format="ini")
        ]
        with tempfile.TemporaryDirectory() as tmp:
            ini_path = Path(tmp) / "settings.ini"
            ini_path.write_text("[General]\nlang = zh_CN\n", encoding="utf-8")

            files = probe_config_files(spec_copy, tmp)
            self.assertTrue(files[0]["valid"])

            read_res = read_config_file_slot(spec_copy, tmp, "my_ini")
            self.assertTrue(read_res["success"])
            self.assertEqual(read_res["content"]["General"]["lang"], "zh_CN")

            # 非法 INI 语法不得覆写原文件
            bad_res = write_config_file_slot(spec_copy, tmp, "my_ini", raw_text="broken_line_no_section")
            self.assertFalse(bad_res["success"])
            self.assertIn("lang = zh_CN", ini_path.read_text(encoding="utf-8"))

            good_res = write_config_file_slot(spec_copy, tmp, "my_ini", raw_text="[General]\nlang = en_US\n")
            self.assertTrue(good_res["success"])
            cp = configparser.ConfigParser()
            cp.read(ini_path, encoding="utf-8")
            self.assertEqual(cp["General"]["lang"], "en_US")


class TestConfigSnapshotAndRunnerIntegration(unittest.TestCase):
    def setUp(self):
        adapter_registry.reload()

    def test_snapshot_temporary_override_and_crash_recovery(self):
        ad = adapter_registry.get_adapter("zzzauto")
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as snap_dir:
            grp_dir = Path(tmp) / "config" / "01" / "one_dragon"
            grp_dir.mkdir(parents=True)
            (Path(tmp) / "config" / "one_dragon.yml").write_text(
                "instance_list:\n- idx: 1\n  name: '01'\n  active: true\n",
                encoding="utf-8",
            )
            orig_text = "app_list:\n- app_id: daily_signin\n  enabled: true\n- app_id: coffee\n  enabled: true\n"
            grp_file = grp_dir / "_group.yml"
            grp_file.write_text(orig_text, encoding="utf-8")

            snap_svc = ConfigSnapshotService(snapshot_dir=Path(snap_dir))
            tool = ToolConfig(id="t_zzz_test", name="ZZZTest", adapter_id="zzzauto", root_dir=tmp)

            res = snap_svc.apply_temporary_override(
                ad.spec,
                tool,
                {
                    "enabled": True,
                    "instance_id": "1",
                    "tasks": [
                        {"id": "coffee", "enabled": True},
                        {"id": "daily_signin", "enabled": False},
                    ],
                },
            )
            self.assertTrue(res["success"])
            modified = yaml.safe_load(grp_file.read_text(encoding="utf-8"))
            self.assertEqual(modified["app_list"][0]["app_id"], "coffee")
            self.assertFalse(modified["app_list"][1]["enabled"])

            # 模拟重启崩溃自愈恢复原文件字节
            logs = []
            recovered = snap_svc.restore_all_stale_snapshots(emit_log=lambda m, tid: logs.append((m, tid)))
            self.assertEqual(len(recovered), 1)
            self.assertTrue(recovered[0]["success"])
            self.assertEqual(grp_file.read_text(encoding="utf-8"), orig_text)
            self.assertEqual(list(Path(snap_dir).glob("snap_*.json")), [])

    def test_runner_restores_snapshot_even_when_process_fails(self):
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as snap_dir:
            grp_dir = Path(tmp) / "config" / "01" / "one_dragon"
            grp_dir.mkdir(parents=True)
            (Path(tmp) / "config" / "one_dragon.yml").write_text(
                "instance_list:\n- idx: 1\n  name: '01'\n  active: true\n",
                encoding="utf-8",
            )
            orig_text = "app_list:\n- app_id: daily_signin\n  enabled: true\n- app_id: coffee\n  enabled: true\n"
            grp_file = grp_dir / "_group.yml"
            grp_file.write_text(orig_text, encoding="utf-8")

            fake_exe = Path(tmp) / "OneDragon-Launcher.exe"
            fake_exe.write_bytes(b"MZ")

            tool = ToolConfig(
                id="t_runner_snap",
                name="ZZZSnapRunner",
                adapter_id="zzzauto",
                root_dir=tmp,
                cli_exec_path=str(fake_exe),
                cli_args="-o",
            )
            tool.watchdog.enabled = False

            snap_svc = ConfigSnapshotService(snapshot_dir=Path(snap_dir))

            class _FakeProc:
                pid = 999999
                stdin = None
                stdout = None

                def poll(self):
                    return 1

                def wait(self, timeout=None):
                    return 1

            with patch("gab.services.config_snapshot.config_snapshot_service", snap_svc), \
                 patch("gab.services.runner.subprocess.Popen", side_effect=RuntimeError("boom launch")), \
                 patch.object(config_manager, "add_history_record"), \
                 patch.object(config_manager, "patch_tool_fields"):
                rec = runner_service.run_tool_sync(
                    tool,
                    config_override={
                        "enabled": True,
                        "instance_id": "1",
                        "tasks": [{"id": "daily_signin", "enabled": False}],
                    },
                )
                self.assertEqual(rec.status, "failed")
            # 即使 Popen 启动失败抛异常，本地配置文件也已 100% 字节级还原
            self.assertEqual(grp_file.read_text(encoding="utf-8"), orig_text)


class TestConfigSchemaApiEndpoints(unittest.TestCase):
    def setUp(self):
        adapter_registry.reload()

    def test_config_schema_and_snapshot_api_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as snap_dir:
            grp_dir = Path(tmp) / "config" / "01" / "one_dragon"
            grp_dir.mkdir(parents=True)
            (Path(tmp) / "config" / "one_dragon.yml").write_text(
                "instance_list:\n- idx: 1\n  name: '01'\n  active: true\n",
                encoding="utf-8",
            )
            orig_text = "app_list:\n- app_id: daily_signin\n  enabled: true\n- app_id: coffee\n  enabled: false\n"
            grp_file = grp_dir / "_group.yml"
            grp_file.write_text(orig_text, encoding="utf-8")

            tool = ToolConfig(id="t_api_cfg", name="ZZZApiTest", adapter_id="zzzauto", root_dir=tmp)
            snap_svc = ConfigSnapshotService(snapshot_dir=Path(snap_dir))

            with patch.object(config_manager, "get_tool", return_value=tool), \
                 patch("gab.api.routers.tools.config_snapshot_service", snap_svc):
                client = TestClient(app)

                r_get = client.get("/api/tools/t_api_cfg/config-schema")
                self.assertEqual(r_get.status_code, 200)
                data = r_get.json()["data"]
                seq = data["task_sequence"]
                self.assertTrue(seq["found"])
                self.assertEqual(len(seq["tasks"]), 2)
                self.assertIn("active_pids", data)
                self.assertIn("blackbox_status", data)

                # 永久写回工具源文件的接口已被移除，应返回 404/405
                self.assertIn(client.post("/api/tools/t_api_cfg/task-sequence", json={}).status_code, (404, 405))
                self.assertIn(client.post("/api/tools/t_api_cfg/config-file", json={}).status_code, (404, 405))
                self.assertIn(client.post("/api/tools/t_api_cfg/adapter-settings", json={}).status_code, (404, 405))

                snap = snap_svc.create_snapshot(
                    tool_id="t_api_cfg",
                    root_dir=tmp,
                    rel_paths=["config/01/one_dragon/_group.yml"],
                    kind="manual_backup",
                    note="测试快照回滚",
                )
                self.assertTrue(snap["success"])
                snap_id = snap["snapshot_id"]
                grp_file.write_text("app_list:\n- app_id: coffee\n  enabled: true\n", encoding="utf-8")

                r_snaps = client.get("/api/tools/t_api_cfg/config-snapshots")
                self.assertEqual(r_snaps.status_code, 200)
                self.assertEqual(len(r_snaps.json()["snapshots"]), 1)

                r_rest = client.post(f"/api/tools/t_api_cfg/config-snapshots/{snap_id}/restore")
                self.assertEqual(r_rest.status_code, 200)
                self.assertEqual(grp_file.read_text(encoding="utf-8"), orig_text)

    def test_card_preset_sequence_api_and_non_destructive_runner(self):
        from gab.services.runner import runner_service

        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as snap_dir:
            grp_dir = Path(tmp) / "config" / "01" / "one_dragon"
            grp_dir.mkdir(parents=True)
            (Path(tmp) / "config" / "one_dragon.yml").write_text(
                "instance_list:\n- idx: 1\n  name: '01'\n  active: true\n",
                encoding="utf-8",
            )
            orig_text = "app_list:\n- app_id: daily_signin\n  enabled: true\n- app_id: coffee\n  enabled: true\n"
            grp_file = grp_dir / "_group.yml"
            grp_file.write_text(orig_text, encoding="utf-8")

            fake_exe = Path(tmp) / "OneDragon-Launcher.exe"
            fake_exe.write_bytes(b"MZ")

            tool = ToolConfig(
                id="t_card_preset",
                name="ZZZFlow2",
                adapter_id="zzzauto",
                root_dir=tmp,
                cli_exec_path=str(fake_exe),
                cli_args="-o",
            )
            tool.watchdog.enabled = False
            snap_svc = ConfigSnapshotService(snapshot_dir=Path(snap_dir))

            client = TestClient(app)
            with patch.object(config_manager, "get_tool", return_value=tool), \
                 patch.object(config_manager, "patch_tool_fields", side_effect=lambda tid, **kw: tool.model_copy(update=kw)):
                r_preset = client.post(
                    "/api/tools/t_card_preset/preset-sequence",
                    json={
                        "config_override_enabled": True,
                        "instance_id": "1",
                        "tasks": [{"id": "daily_signin", "enabled": False}, {"id": "coffee", "enabled": True}],
                        "cli_args": "-o -i 1",
                    },
                )
                self.assertEqual(r_preset.status_code, 200)
                saved_tool_dict = r_preset.json()["tool"]
                self.assertTrue(saved_tool_dict["config_override_enabled"])
                self.assertEqual(saved_tool_dict["cli_args"], "-o -i 1")
                self.assertEqual(len(saved_tool_dict["task_overrides"]), 2)
                # 保存卡片预设绝不触碰工具磁盘源文件
                self.assertEqual(grp_file.read_text(encoding="utf-8"), orig_text)

            tool_with_preset = ToolConfig(**saved_tool_dict)
            observed_during_run = []

            def _fake_popen(*args, **kwargs):
                observed_during_run.append(yaml.safe_load(grp_file.read_text(encoding="utf-8")))
                raise RuntimeError("stop after checking override")

            with patch("gab.services.config_snapshot.config_snapshot_service", snap_svc), \
                 patch("gab.services.runner.subprocess.Popen", side_effect=_fake_popen), \
                 patch.object(config_manager, "add_history_record"), \
                 patch.object(config_manager, "patch_tool_fields"):
                runner_service.run_tool_sync(tool_with_preset)

            self.assertEqual(len(observed_during_run), 1)
            self.assertFalse(observed_during_run[0]["app_list"][0]["enabled"])
            self.assertTrue(observed_during_run[0]["app_list"][1]["enabled"])
            self.assertEqual(grp_file.read_text(encoding="utf-8"), orig_text)

    def test_sibling_cards_same_root_conflict_and_execution_arg_edges(self):
        from gab.services.runner import RunnerService, runner_service

        with tempfile.TemporaryDirectory() as tmp:
            flow1 = ToolConfig(id="t_flow1", name="MaaFgo (流程 1)", adapter_id="maafgo", root_dir=tmp, cli_args="--autostart")
            flow2 = ToolConfig(id="t_flow2", name="MaaFgo (流程 2)", adapter_id="maafgo", root_dir=tmp, cli_args="--autostart -i 配置1")

            ctx = runner_service.try_reserve_tool(flow1)
            self.assertIsNotNone(ctx)
            try:
                res2 = runner_service.start_tool_async(flow2)
                self.assertFalse(res2["success"])
                self.assertIn("MaaFgo (流程 1)", res2["error"])

                client = TestClient(app)
                with patch.object(config_manager, "get_tool", return_value=flow2):
                    r_rest = client.post("/api/tools/t_flow2/config-snapshots/snap_dummy/restore")
                    self.assertEqual(r_rest.status_code, 400)
                    self.assertIn("MaaFgo (流程 1)", r_rest.json()["detail"])
            finally:
                with runner_service._lock:
                    runner_service.active_contexts.pop("t_flow1", None)

            # param_mode=custom 且自定义参数显式留空时，不应错误回退到 tool.cli_args
            from gab.services.process_launcher import resolve_execution_target

            _, forced_empty_args, _, _ = resolve_execution_target(
                flow1, override_args="", use_gui=False, force_override_args=True
            )
            self.assertEqual(forced_empty_args, "")

            # use_gui=True 且 gui_args 留空时，应继承卡片预设 cli_args
            _, gui_inherited_args, _, eff_gui = resolve_execution_target(
                flow1, override_args="", use_gui=True, force_override_args=False
            )
            self.assertTrue(eff_gui)
            self.assertEqual(gui_inherited_args, "--autostart")

    def test_mxu_meta_format_keeps_all_cascade_keys_without_truncation(self):
        from gab.adapters.config_engine import _format_task_meta_summary

        mxu_options = {
            "chapter": {"type": "select", "caseName": "奏章", "value": "OrdealCall"},
            "冬木": {"type": "select", "caseName": "宅邸残迹", "value": "F"},
            "奥尔良": {"type": "select", "caseName": "蒂耶尔", "value": "O"},
            "OrdealCall": {"type": "select", "caseName": "月光矿区", "value": "OC"},
            "次数限制": {"type": "switch", "value": True},
        }
        summary = _format_task_meta_summary(mxu_options, meta_format="mxu_options")
        self.assertIn("OrdealCall: 月光矿区", summary)
        self.assertIn("次数限制: 开", summary)

        flat_opts = {"k1": "v1", "k2": "v2", "k3": "v3", "k4": "v4"}
        flat_summary = _format_task_meta_summary(flat_opts, meta_format="flat_kv")
        self.assertIn("k4: v4", flat_summary)

    def test_blackbox_profile_capture_diff_and_sandbox_restore(self):
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as snap_dir:
            cfg_dir = Path(tmp) / "cfg"
            cfg_dir.mkdir(parents=True)
            cfg_file = cfg_dir / "custom_tool.json"
            disk_orig = b'{"profile": "default_disk", "stage": "A"}\n'
            cfg_file.write_bytes(disk_orig)

            # 捕获黑盒模板 A 时的磁盘内容
            profile_a_bytes = b'{"profile": "card_template_A", "stage": "OC"}\n'
            cfg_file.write_bytes(profile_a_bytes)

            fake_exe = Path(tmp) / "custom_bot.exe"
            fake_exe.write_bytes(b"MZ")

            tool = ToolConfig(
                id="t_generic_bb",
                name="异构通用脚本",
                adapter_id="generic",
                root_dir=tmp,
                cli_exec_path=str(fake_exe),
                cli_args="--run",
            )
            tool.watchdog.enabled = False
            snap_svc = ConfigSnapshotService(snapshot_dir=Path(snap_dir))

            client = TestClient(app)
            with patch.object(config_manager, "get_tool", return_value=tool), \
                 patch.object(config_manager, "patch_tool_fields", side_effect=lambda tid, **kw: tool.model_copy(update=kw)), \
                 patch("gab.api.routers.tools.config_snapshot_service", snap_svc):
                # 越界路径必须被拦截
                r_bad = client.post("/api/tools/t_generic_bb/blackbox-profile", json={"rel_paths": ["../evil.json"]})
                self.assertEqual(r_bad.status_code, 400)

                r_cap = client.post("/api/tools/t_generic_bb/blackbox-profile", json={"rel_paths": ["cfg/custom_tool.json"]})
                self.assertEqual(r_cap.status_code, 200)
                saved_tool_dict = r_cap.json()["tool"]
                self.assertEqual(saved_tool_dict["config_override_mode"], "blackbox")
                self.assertTrue(saved_tool_dict["config_override_enabled"])
                self.assertEqual(r_cap.json()["blackbox_status"][0]["status"], "matched")

            # 用户之后在原工具里改成了 disk_orig，验证 config-schema 返回 modified 状态
            cfg_file.write_bytes(disk_orig)
            bb_tool = ToolConfig(**saved_tool_dict)
            with patch.object(config_manager, "get_tool", return_value=bb_tool), \
                 patch.object(config_manager, "patch_tool_fields", side_effect=lambda tid, **kw: bb_tool.model_copy(update=kw)), \
                 patch("gab.api.routers.tools.config_snapshot_service", snap_svc):
                r_schema = client.get("/api/tools/t_generic_bb/config-schema")
                self.assertEqual(r_schema.status_code, 200)
                self.assertEqual(r_schema.json()["data"]["blackbox_status"][0]["status"], "modified")

                r_del = client.delete("/api/tools/t_generic_bb/blackbox-profile")
                self.assertEqual(r_del.status_code, 200)
                self.assertEqual(r_del.json()["tool"]["blackbox_profile_files"], [])
                self.assertFalse(r_del.json()["tool"]["config_override_enabled"])

            # 运行期自动快照 disk_orig -> 写入 profile_a_bytes -> 即使启动失败也在 finally 原字节还原 disk_orig
            observed_bytes = []

            def _fake_popen(*args, **kwargs):
                observed_bytes.append(cfg_file.read_bytes())
                raise RuntimeError("abort after blackbox swap check")

            with patch("gab.services.config_snapshot.config_snapshot_service", snap_svc), \
                 patch("gab.services.runner.subprocess.Popen", side_effect=_fake_popen), \
                 patch.object(config_manager, "add_history_record"), \
                 patch.object(config_manager, "patch_tool_fields"):
                runner_service.run_tool_sync(bb_tool)

            self.assertEqual(observed_bytes, [profile_a_bytes])
            self.assertEqual(cfg_file.read_bytes(), disk_orig)


