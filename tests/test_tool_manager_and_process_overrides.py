# -*- coding: utf-8 -*-
"""
ToolEntry / ProcessConfig 三层解耦、v1→v2 无损迁移、工具与流程路由契约测试
"""

import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from gab.api.server import app
from gab.core import config as cfg_mod
from gab.core.config import ConfigManager, config_manager
from gab.core.models import (
    GameEntry,
    ProcessConfig,
    ProcessControlPolicy,
    ResolvedProcess,
    ScheduleItem,
    SequenceStep,
    TaskQueueConfig,
    ToolEntry,
    WatchdogConfig,
    WindowControlConfig,
)
from gab.services.game_env import game_env_manager, resolve_effective_window_control
from gab.services.runner import runner_service
from gab.services.tool_manager import (
    normalize_tool_root,
    tool_manager,
)


class ToolManagerTestBase(unittest.TestCase):
    def setUp(self):
        self._orig_games = [g.model_copy(deep=True) for g in config_manager.config.games]
        self._orig_tools = [t.model_copy(deep=True) for t in config_manager.config.tools]
        self._orig_processes = [p.model_copy(deep=True) for p in config_manager.config.processes]
        self._orig_queues = [q.model_copy(deep=True) for q in config_manager.config.queues]
        self._orig_schedules = [s.model_copy(deep=True) for s in config_manager.config.schedules]
        config_manager.config.games = []
        config_manager.config.tools = []
        config_manager.config.processes = []
        config_manager.config.queues = []
        config_manager.config.schedules = []
        self.client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))

    def tearDown(self):
        config_manager.config.games = self._orig_games
        config_manager.config.tools = self._orig_tools
        config_manager.config.processes = self._orig_processes
        config_manager.config.queues = self._orig_queues
        config_manager.config.schedules = self._orig_schedules
        with runner_service._lock:
            runner_service.active_contexts.clear()


class TestV1ToV2MigrationAndPersistence(ToolManagerTestBase):
    def test_v1_to_v2_auto_backup_and_lossless_migration(self):
        with tempfile.TemporaryDirectory() as tmp:
            single_root = Path(tmp) / "single_tool"
            shared_root = Path(tmp) / "shared_tool"
            single_root.mkdir()
            shared_root.mkdir()
            cfg_path = Path(tmp) / "gab_config.json"
            original_text = json.dumps(
                {
                    "host": "127.0.0.1",
                    "port": 8765,
                    "games": [],
                    "tools": [
                        {
                            "id": "p_single",
                            "name": "单流程脚本",
                            "game_name": "GameA",
                            "root_dir": str(single_root),
                            "adapter_id": "generic",
                            "cli_exec_path": "run.py",
                            "cli_args": "--one",
                            "emulator_dir": r"C:\LegacyLD",
                            "emulator_index": 1,
                            "auto_start_emulator": True,
                            "close_emulator_after": True,
                            "process_policy": "standard",
                            "tool_type": "cli",
                            "watchdog": {
                                "enabled": True,
                                "max_duration_minutes": 30,
                                "kill_game_on_stuck": True,
                                "game_process_names": ["LegacyGame.exe"],
                            },
                        },
                        {
                            "id": "p_multi_1",
                            "name": "MultiFlow1",
                            "game_name": "GameA",
                            "root_dir": str(shared_root),
                            "adapter_id": "generic",
                            "cli_args": "--m1",
                            "watchdog": {},
                        },
                        {
                            "id": "p_multi_2",
                            "name": "MultiFlow2",
                            "game_name": "GameA",
                            "root_dir": str(shared_root),
                            "adapter_id": "generic",
                            "cli_args": "--m2",
                            "watchdog": {},
                        },
                    ],
                    "queues": [
                        {
                            "id": "q_v1",
                            "name": "V1队列",
                            "steps": [
                                {"step_id": "s1", "tool_id": "p_single", "wait_after_seconds": 0},
                                {"step_id": "s2", "tool_id": "p_multi_1", "wait_after_seconds": 5},
                            ],
                        }
                    ],
                    "schedules": [
                        {
                            "id": "sc_v1_tool",
                            "name": "V1单流程定时",
                            "target_type": "tool",
                            "target_id": "p_multi_2",
                            "schedule_mode": "daily",
                            "daily_time": "04:30",
                        },
                        {
                            "id": "sc_v1_q",
                            "name": "V1队列定时",
                            "target_type": "queue",
                            "target_id": "q_v1",
                        },
                    ],
                },
                ensure_ascii=False,
                indent=2,
            )
            cfg_path.write_text(original_text, encoding="utf-8")

            with patch.object(cfg_mod, "CONFIG_FILE", cfg_path):
                mgr = ConfigManager.__new__(ConfigManager)
                mgr._lock = threading.RLock()
                mgr.config = mgr._load_or_create_default()

                backup_path = cfg_path.with_name(cfg_path.name + ".v1.bak")
                self.assertTrue(backup_path.is_file())
                self.assertEqual(backup_path.read_text(encoding="utf-8"), original_text)

                loaded = mgr.config
                self.assertEqual(loaded.schema_version, 2)
                self.assertEqual(len(loaded.games), 1)
                game = loaded.games[0]
                self.assertEqual(game.name, "GameA")
                self.assertEqual(game.platform, "emulator")
                self.assertEqual(game.emulator_dir, r"C:\LegacyLD")
                self.assertEqual(game.emulator_index, 1)
                self.assertEqual(game.game_process_names, ["LegacyGame.exe"])

                self.assertEqual(len(loaded.tools), 2)
                self.assertEqual({p.id for p in loaded.processes}, {"p_single", "p_multi_1", "p_multi_2"})
                tools_by_id = {t.id: t for t in loaded.tools}
                procs_by_id = {p.id: p for p in loaded.processes}
                self.assertEqual(procs_by_id["p_multi_1"].tool_id, procs_by_id["p_multi_2"].tool_id)
                self.assertNotEqual(procs_by_id["p_single"].tool_id, procs_by_id["p_multi_1"].tool_id)
                self.assertIn(procs_by_id["p_single"].tool_id, tools_by_id)
                self.assertEqual(procs_by_id["p_single"].cli_args, "--one")
                self.assertEqual(procs_by_id["p_multi_1"].cli_args, "--m1")
                self.assertEqual(procs_by_id["p_multi_2"].cli_args, "--m2")
                self.assertEqual(tools_by_id[procs_by_id["p_multi_1"].tool_id].name, "shared_tool")
                self.assertEqual(len(loaded.queues), 1)
                self.assertEqual(
                    [s.tool_id for s in loaded.queues[0].steps],
                    ["p_single", "p_multi_1"],
                )
                self.assertEqual(
                    {s.id: s.target_id for s in loaded.schedules},
                    {"sc_v1_tool": "p_multi_2", "sc_v1_q": "q_v1"},
                )
                for sched in loaded.schedules:
                    if sched.target_type == "tool":
                        self.assertIn(sched.target_id, procs_by_id)
                    else:
                        self.assertIn(sched.target_id, [q.id for q in loaded.queues])

                persisted = json.loads(cfg_path.read_text(encoding="utf-8"))
                self.assertEqual(persisted["schema_version"], 2)
                self.assertIn("processes", persisted)
                forbidden_tool_keys = {
                    "emulator_dir",
                    "emulator_index",
                    "auto_start_emulator",
                    "close_emulator_after",
                    "process_policy",
                    "game_name",
                    "tool_type",
                    "cli_args",
                    "watchdog",
                }
                for tool_dict in persisted["tools"]:
                    self.assertFalse(forbidden_tool_keys & set(tool_dict.keys()))
                for proc_dict in persisted["processes"]:
                    wd = proc_dict.get("watchdog") or {}
                    self.assertNotIn("kill_game_on_stuck", wd)
                    self.assertNotIn("game_process_names", wd)

    def test_create_zero_process_tool_persists_across_reload(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg_path = Path(tmp) / "gab_config.json"
            root = Path(tmp) / "ZeroToolRoot"
            root.mkdir()
            with patch.object(cfg_mod, "CONFIG_FILE", cfg_path):
                r_create = self.client.post(
                    "/api/tools",
                    json={
                        "id": "t_zero_proc",
                        "name": "ZeroProcTool",
                        "adapter_id": "generic",
                        "root_dir": str(root),
                    },
                )
                self.assertEqual(r_create.status_code, 200)
                body = r_create.json()
                self.assertTrue(body["success"])
                self.assertEqual(body["tool"]["id"], "t_zero_proc")
                self.assertEqual(body["tool"]["process_count"], 0)
                self.assertEqual(body["tool"]["process_ids"], [])
                self.assertTrue(cfg_path.is_file())

                r_list = self.client.get("/api/tools")
                self.assertEqual(r_list.status_code, 200)
                listed = r_list.json()["tools"]
                self.assertEqual(len(listed), 1)
                self.assertEqual(listed[0]["id"], "t_zero_proc")
                self.assertEqual(listed[0]["processes"], [])

                reloaded_mgr = ConfigManager.__new__(ConfigManager)
                reloaded_mgr._lock = threading.RLock()
                reloaded_mgr.config = reloaded_mgr._load_or_create_default()
                self.assertEqual([t.id for t in reloaded_mgr.config.tools], ["t_zero_proc"])
                self.assertEqual(reloaded_mgr.config.tools[0].name, "ZeroProcTool")
                self.assertEqual(reloaded_mgr.config.processes, [])


class TestToolProcessDecouplingApi(ToolManagerTestBase):
    def test_process_rename_does_not_pollute_tool_name_and_vice_versa(self):
        tool = ToolEntry(id="t_rename", name="OriginalTool", adapter_id="generic")
        config_manager.config.tools = [tool]
        with patch.object(config_manager, "save"):
            r_create = self.client.post(
                "/api/processes",
                json={"id": "p_rename", "tool_id": tool.id, "name": "FlowOne", "cli_args": "--one"},
            )
            self.assertEqual(r_create.status_code, 200)
            self.assertEqual(r_create.json()["process"]["name"], "FlowOne")

            r_rename_proc = self.client.post(
                "/api/processes",
                json={"id": "p_rename", "tool_id": tool.id, "name": "FlowTwo", "cli_args": "--two"},
            )
            self.assertEqual(r_rename_proc.status_code, 200)
            self.assertEqual(r_rename_proc.json()["process"]["name"], "FlowTwo")
            saved_tool = config_manager.get_tool(tool.id)
            self.assertIsNotNone(saved_tool)
            assert saved_tool is not None
            self.assertEqual(saved_tool.name, "OriginalTool")
            proc_renamed = config_manager.get_process("p_rename")
            self.assertIsNotNone(proc_renamed)
            assert proc_renamed is not None
            self.assertEqual(proc_renamed.name, "FlowTwo")

            r_list = self.client.get("/api/tools")
            self.assertEqual(r_list.status_code, 200)
            tool_item = r_list.json()["tools"][0]
            self.assertEqual(tool_item["name"], "OriginalTool")
            self.assertEqual(tool_item["processes"][0]["name"], "FlowTwo")

            r_rename_tool = self.client.post(
                "/api/tools",
                json={"id": tool.id, "name": "RenamedTool", "adapter_id": "generic"},
            )
            self.assertEqual(r_rename_tool.status_code, 200)
            self.assertEqual(r_rename_tool.json()["tool"]["name"], "RenamedTool")
            proc_after = config_manager.get_process("p_rename")
            self.assertIsNotNone(proc_after)
            assert proc_after is not None
            self.assertEqual(proc_after.name, "FlowTwo")
            self.assertEqual(proc_after.cli_args, "--two")

    def test_delete_last_process_keeps_tool_and_cleans_refs(self):
        tool = ToolEntry(id="t_last", name="KeepTool", adapter_id="generic")
        proc = ProcessConfig(id="p_last", tool_id=tool.id, name="OnlyFlow")
        queue = TaskQueueConfig(
            id="q_last",
            name="Q",
            steps=[SequenceStep(step_id="s1", tool_id=proc.id)],
        )
        sc_tool = ScheduleItem(id="sc_tool_last", name="S1", target_type="tool", target_id=proc.id)
        sc_queue = ScheduleItem(id="sc_queue_last", name="SQ", target_type="queue", target_id=queue.id)
        config_manager.config.tools = [tool]
        config_manager.config.processes = [proc]
        config_manager.config.queues = [queue]
        config_manager.config.schedules = [sc_tool, sc_queue]

        with patch.object(config_manager, "save"):
            r_del = self.client.delete(f"/api/processes/{proc.id}")
            self.assertEqual(r_del.status_code, 200)
            body = r_del.json()
            self.assertTrue(body["success"])
            self.assertEqual(body["deleted_process_ids"], [proc.id])
            self.assertEqual(body["removed_queue_steps"], 1)
            self.assertEqual(body["removed_schedules"], 1)

        self.assertIsNone(config_manager.get_process(proc.id))
        kept_tool = config_manager.get_tool(tool.id)
        self.assertIsNotNone(kept_tool)
        assert kept_tool is not None
        self.assertEqual(kept_tool.name, "KeepTool")
        self.assertEqual(config_manager.config.processes, [])
        self.assertEqual(config_manager.config.queues[0].steps, [])
        self.assertEqual({s.id for s in config_manager.config.schedules}, {sc_queue.id})
        summaries = tool_manager.list_tools_with_summary()
        self.assertEqual(len(summaries), 1)
        self.assertEqual(summaries[0]["process_count"], 0)

    def test_delete_tool_running_guard_409_and_cascade_cleanup(self):
        tool_target = ToolEntry(id="t_target", name="TargetTool", adapter_id="generic")
        tool_other = ToolEntry(id="t_other", name="OtherTool", adapter_id="generic")
        p1 = ProcessConfig(id="p_del_1", tool_id=tool_target.id, name="流程一")
        p2 = ProcessConfig(id="p_del_2", tool_id=tool_target.id, name="运行中流程")
        p_keep = ProcessConfig(id="p_del_keep", tool_id=tool_other.id, name="保留流程")
        queue = TaskQueueConfig(
            id="q_del",
            name="Q",
            steps=[
                SequenceStep(step_id="s1", tool_id=p1.id),
                SequenceStep(step_id="s2", tool_id=p2.id),
                SequenceStep(step_id="s3", tool_id=p_keep.id),
            ],
        )
        schedules = [
            ScheduleItem(id="sc_p1", name="S1", target_type="tool", target_id=p1.id),
            ScheduleItem(id="sc_p2", name="S2", target_type="tool", target_id=p2.id),
            ScheduleItem(id="sc_keep", name="SK", target_type="tool", target_id=p_keep.id),
            ScheduleItem(id="sc_q", name="SQ", target_type="queue", target_id=queue.id),
        ]
        config_manager.config.tools = [tool_target, tool_other]
        config_manager.config.processes = [p1, p2, p_keep]
        config_manager.config.queues = [queue]
        config_manager.config.schedules = schedules

        with patch.object(config_manager, "save"):
            with patch.object(runner_service, "is_tool_running", side_effect=lambda pid: pid == p2.id):
                r_409 = self.client.delete(f"/api/tools/{tool_target.id}")
            self.assertEqual(r_409.status_code, 409)
            self.assertIn("运行中流程", r_409.json()["detail"])
            self.assertEqual(len(config_manager.config.tools), 2)
            self.assertEqual(len(config_manager.config.processes), 3)
            self.assertEqual(len(config_manager.config.queues[0].steps), 3)
            self.assertEqual(len(config_manager.config.schedules), 4)

            with patch.object(runner_service, "is_tool_running", return_value=False):
                r_ok = self.client.delete(f"/api/tools/{tool_target.id}")
            self.assertEqual(r_ok.status_code, 200)
            body = r_ok.json()
            self.assertTrue(body["success"])
            self.assertEqual(body["deleted_tool_ids"], [tool_target.id])
            self.assertEqual(set(body["deleted_process_ids"]), {p1.id, p2.id})
            self.assertEqual(body["removed_queue_steps"], 2)
            self.assertEqual(body["removed_schedules"], 2)

            r_missing = self.client.delete("/api/tools/no_such_tool")
            self.assertEqual(r_missing.status_code, 404)

        self.assertEqual([t.id for t in config_manager.config.tools], [tool_other.id])
        self.assertEqual([p.id for p in config_manager.config.processes], [p_keep.id])
        self.assertEqual([s.tool_id for s in config_manager.config.queues[0].steps], [p_keep.id])
        self.assertEqual({s.id for s in config_manager.config.schedules}, {"sc_keep", "sc_q"})

    def test_cross_game_same_root_isolation_and_runtime_mutex(self):
        with tempfile.TemporaryDirectory() as tmp:
            shared_root = Path(tmp) / "SharedRoot"
            shared_root.mkdir()
            g1 = GameEntry(id="g_iso_1", name="GameOne")
            g2 = GameEntry(id="g_iso_2", name="GameTwo")
            t_a = ToolEntry(
                id="t_iso_a",
                game_id=g1.id,
                name="GameATool",
                adapter_id="generic",
                root_dir=str(shared_root),
            )
            t_b = ToolEntry(
                id="t_iso_b",
                game_id=g2.id,
                name="GameBTool",
                adapter_id="generic",
                root_dir=str(shared_root).upper() if os.name == "nt" else str(shared_root),
            )
            p_a = ProcessConfig(id="p_iso_a", tool_id=t_a.id, name="GameAFlow")
            p_b = ProcessConfig(id="p_iso_b", tool_id=t_b.id, name="GameBFlow")
            config_manager.config.games = [g1, g2]
            config_manager.config.tools = [t_a, t_b]
            config_manager.config.processes = [p_a, p_b]

            self.assertEqual(normalize_tool_root(str(shared_root)), normalize_tool_root(t_b.root_dir))
            with patch.object(config_manager, "save"):
                r_update = self.client.post(
                    "/api/tools",
                    json={
                        "id": t_a.id,
                        "game_id": g1.id,
                        "name": "GameAToolRenamed",
                        "adapter_id": "generic",
                        "root_dir": str(shared_root),
                        "web_ui_url": "http://127.0.0.1:19999",
                    },
                )
                self.assertEqual(r_update.status_code, 200)

                r_list = self.client.get("/api/tools")
                self.assertEqual(r_list.status_code, 200)
                by_id = {item["id"]: item for item in r_list.json()["tools"]}
                self.assertEqual(by_id[t_a.id]["name"], "GameAToolRenamed")
                self.assertEqual(by_id[t_a.id]["web_ui_url"], "http://127.0.0.1:19999")
                self.assertEqual(by_id[t_a.id]["process_count"], 1)
                self.assertEqual(by_id[t_b.id]["name"], "GameBTool")
                self.assertEqual(by_id[t_b.id]["web_ui_url"], "")
                self.assertEqual(by_id[t_b.id]["process_count"], 1)
                other_tool = config_manager.get_tool(t_b.id)
                self.assertIsNotNone(other_tool)
                assert other_tool is not None
                self.assertEqual(other_tool.name, "GameBTool")
                self.assertEqual(other_tool.web_ui_url, "")

                resolved_a = config_manager.get_resolved_process(p_a.id)
                resolved_b = config_manager.get_resolved_process(p_b.id)
                self.assertIsNotNone(resolved_a)
                self.assertIsNotNone(resolved_b)
                assert resolved_a is not None and resolved_b is not None
                ctx_a = runner_service.try_reserve_tool(resolved_a, trigger_source="manual")
                self.assertIsNotNone(ctx_a)
                self.assertIsNone(runner_service.try_reserve_tool(resolved_b, trigger_source="manual"))
                res_b = runner_service.start_tool_async(resolved_b, trigger_source="manual")
                self.assertFalse(res_b["success"])
                self.assertIn(resolved_a.name, res_b["error"])


class TestProcessOverridesAndSummary(ToolManagerTestBase):
    def test_resolve_policy_and_window_control_from_process_overrides(self):
        game = GameEntry(
            id="g1",
            name="G1",
            platform="emulator",
            emulator_dir=r"C:\LD",
            emulator_index=1,
            process_policy=ProcessControlPolicy.PIPELINE,
            policy_custom_config={"post_on_success": "keep_alive"},
            window_control=WindowControlConfig(window_mode="windowed", target_width=1024, target_height=768),
        )
        tool = ToolEntry(id="t_base", name="Base", game_id="g1")
        base_proc = ProcessConfig(id="p_base", tool_id=tool.id, name="BaseFlow")
        base_resolved = ResolvedProcess.from_entities(base_proc, tool, game)

        default_policy = game_env_manager.resolve_game_policy(game, base_resolved)
        self.assertEqual(default_policy["post_on_success"], "close_game_only")
        self.assertTrue(default_policy["pre_start"])
        self.assertIs(resolve_effective_window_control(game, None), game.window_control)
        self.assertIs(resolve_effective_window_control(game, base_resolved), game.window_control)

        win_override = WindowControlConfig(
            window_mode="borderless",
            target_width=1280,
            target_height=720,
            win32_enforce=True,
        )
        keep_proc = ProcessConfig(
            id="p_keep",
            tool_id=tool.id,
            name="KeepFlow",
            process_policy_override=ProcessControlPolicy.KEEP_ALIVE,
            window_control_override=win_override,
        )
        keep_resolved = ResolvedProcess.from_entities(keep_proc, tool, game)
        keep_policy = game_env_manager.resolve_game_policy(game, keep_resolved)
        self.assertFalse(keep_policy["pre_start"])
        self.assertEqual(keep_policy["post_on_success"], "keep_alive")
        self.assertEqual(keep_policy["post_on_failure"], "keep_alive")
        effective_win = resolve_effective_window_control(game, keep_resolved)
        self.assertIsNotNone(effective_win)
        assert effective_win is not None
        self.assertEqual(effective_win.window_mode, "borderless")
        self.assertEqual(effective_win.target_width, 1280)
        self.assertEqual(effective_win.target_height, 720)
        self.assertTrue(effective_win.win32_enforce)

        custom_proc = ProcessConfig(
            id="p_custom",
            tool_id=tool.id,
            name="CustomFlow",
            process_policy_override=ProcessControlPolicy.CUSTOM,
            policy_custom_config_override={
                "pre_start_emulator": False,
                "post_on_success": "close_game_only",
            },
        )
        custom_resolved = ResolvedProcess.from_entities(custom_proc, tool, game)
        custom_policy = game_env_manager.resolve_game_policy(game, custom_resolved)
        self.assertFalse(custom_policy["pre_start"])
        self.assertEqual(custom_policy["post_on_success"], "close_game_only")

        custom_empty_proc = ProcessConfig(
            id="p_custom_empty",
            tool_id=tool.id,
            name="CustomEmptyFlow",
            process_policy_override=ProcessControlPolicy.CUSTOM,
            policy_custom_config_override={},
        )
        fallback_custom = game_env_manager.resolve_game_policy(
            game, ResolvedProcess.from_entities(custom_empty_proc, tool, game)
        )
        self.assertEqual(fallback_custom["post_on_success"], "keep_alive")

    def test_process_override_validator_and_prepare_passes_effective_window_control(self):
        self.assertIsNone(ProcessConfig(name="blank", process_policy_override="   ").process_policy_override)
        self.assertIsNone(ProcessConfig(name="bad", process_policy_override="unknown").process_policy_override)
        parsed = ProcessConfig(name="ok", process_policy_override="pipeline")
        self.assertEqual(parsed.process_policy_override, ProcessControlPolicy.PIPELINE)

        game = GameEntry(
            id="g_pc",
            name="PCGame",
            platform="pc",
            process_policy=ProcessControlPolicy.STANDARD,
            window_control=WindowControlConfig(window_mode="windowed", target_width=800, target_height=600),
        )
        override_win = WindowControlConfig(window_mode="borderless", target_width=1920, target_height=1080)
        tool = ToolEntry(id="t_pc", name="PCTool", game_id="g_pc")
        proc = ProcessConfig(id="p_pc", tool_id=tool.id, name="PCFlow", window_control_override=override_win)
        resolved = ResolvedProcess.from_entities(proc, tool, game)
        ctx = SimpleNamespace(stop_requested=False)
        with patch.object(game_env_manager, "launch_pc_game_client") as mock_launch:
            ok = game_env_manager.prepare_game_environment(
                game,
                resolved,
                force_restart=False,
                ctx=ctx,
                emit_log=lambda *_: None,
                interruptible_sleep=lambda *_: True,
                terminate_fn=lambda *_: None,
            )
        self.assertTrue(ok)
        mock_launch.assert_called_once()
        passed_win = mock_launch.call_args.kwargs.get("window_control")
        self.assertIsNotNone(passed_win)
        assert passed_win is not None
        self.assertEqual(passed_win.window_mode, "borderless")
        self.assertEqual(passed_win.target_width, 1920)
        self.assertEqual(passed_win.target_height, 1080)

    def test_build_tool_summary_reflects_process_overrides(self):
        tool = ToolEntry(id="t_sum", name="SummaryTool", adapter_id="generic")
        p_plain = ProcessConfig(id="p_plain", tool_id=tool.id, name="Plain")
        p_override = ProcessConfig(
            id="p_override",
            tool_id=tool.id,
            name="OverrideFlow",
            process_policy_override=ProcessControlPolicy.PIPELINE,
            window_control_override=WindowControlConfig(window_mode="borderless"),
            watchdog=WatchdogConfig(max_duration_minutes=17),
        )
        summary = tool_manager.build_tool_summary(tool, [p_plain, p_override])
        self.assertEqual(summary["id"], tool.id)
        self.assertEqual(summary["process_count"], 2)
        self.assertEqual(summary["process_ids"], [p_plain.id, p_override.id])
        by_id = {p["id"]: p for p in summary["processes"]}
        self.assertTrue(by_id[p_override.id]["has_policy_override"])
        self.assertTrue(by_id[p_override.id]["has_window_override"])
        self.assertFalse(by_id[p_plain.id]["has_policy_override"])
        self.assertFalse(by_id[p_plain.id]["has_window_override"])

    def test_tool_level_web_takeover_supports_zero_and_multi_process_tools(self):
        game = GameEntry(id="g_web", name="WebGame")
        tool_zero = ToolEntry(
            id="t_web_zero",
            game_id=game.id,
            name="ZeroFlowWebTool",
            adapter_id="generic",
            web_ui_url="http://127.0.0.1:12701",
        )
        tool_multi = ToolEntry(
            id="t_web_multi",
            game_id=game.id,
            name="MultiFlowWebTool",
            adapter_id="generic",
            web_ui_url="http://127.0.0.1:12702",
        )
        p1 = ProcessConfig(id="p_web_1", tool_id=tool_multi.id, name="Flow 1")
        p2 = ProcessConfig(id="p_web_2", tool_id=tool_multi.id, name="Flow 2")
        config_manager.config.games = [game]
        config_manager.config.tools = [tool_zero, tool_multi]
        config_manager.config.processes = [p1, p2]

        captured_ids: list[str] = []

        def fake_takeover(resolved, auto_start=True):
            captured_ids.append(resolved.id)
            return {
                "success": True,
                "ready": True,
                "url": resolved.web_ui_url,
                "auto_start": auto_start,
            }

        with (
            patch.object(runner_service, "takeover_web_service", side_effect=fake_takeover),
            patch.object(runner_service, "stop_web_service", return_value={"success": True}) as mock_stop,
            patch.object(runner_service, "is_tool_running", side_effect=lambda pid: pid == p2.id),
        ):
            r_zero = self.client.post(f"/api/tools/{tool_zero.id}/web-takeover?auto_start=false")
            self.assertEqual(r_zero.status_code, 200)
            self.assertEqual(r_zero.json()["url"], "http://127.0.0.1:12701")

            r_multi = self.client.post(f"/api/tools/{tool_multi.id}/web-takeover?auto_start=true")
            self.assertEqual(r_multi.status_code, 200)
            self.assertEqual(r_multi.json()["url"], "http://127.0.0.1:12702")

            r_stop = self.client.post(f"/api/tools/{tool_multi.id}/stop-web-service")
            self.assertEqual(r_stop.status_code, 200)
            self.assertTrue(r_stop.json()["success"])
            mock_stop.assert_called_once()

            r_missing = self.client.post("/api/tools/no_such_tool/web-takeover")
            self.assertEqual(r_missing.status_code, 404)

        self.assertEqual(captured_ids, [tool_zero.id, p2.id])

    def test_tool_level_launch_gui_zero_process_and_gui_path_priority(self):
        from types import SimpleNamespace
        from gab.core.models import ResolvedProcess
        from gab.services.process_launcher import launch_tool_client

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "BBChannel"
            root.mkdir()
            cli_exe = root / "bb_cli.exe"
            gui_exe = root / "BBchannel.exe"
            cli_exe.write_bytes(b"MZ")
            gui_exe.write_bytes(b"MZ")

            game = GameEntry(id="g_gui_1", name="FGO")
            tool_zero = ToolEntry(
                id="t_gui_zero",
                game_id=game.id,
                name="BBChannel",
                adapter_id="generic",
                root_dir=str(root),
                cli_exec_path="bb_cli.exe",
                gui_exec_path="BBchannel.exe",
            )
            config_manager.config.games = [game]
            config_manager.config.tools = [tool_zero]
            config_manager.config.processes = []

            captured: list[tuple[str, str, bool]] = []

            def fake_launch(resolved, background=False):
                captured.append((resolved.id, resolved.gui_exec_path, background))
                return {"success": True, "pid": 43210, "message": "ok"}

            with patch.object(runner_service, "launch_tool_client", side_effect=fake_launch):
                r_ok = self.client.post(f"/api/tools/{tool_zero.id}/launch-gui")
                self.assertEqual(r_ok.status_code, 200)
                self.assertTrue(r_ok.json()["success"])

                r_missing = self.client.post("/api/tools/no_such_tool/launch-gui")
                self.assertEqual(r_missing.status_code, 404)

            self.assertEqual(captured, [(tool_zero.id, "BBchannel.exe", False)])

            # 直接验证 launch_tool_client 优先使用 gui_exec_path（同填 CLI+GUI 时不误启 CLI）
            fake_runner = SimpleNamespace(
                emit_system_log=lambda *args, **kwargs: None,
                broadcast_event=lambda *args, **kwargs: None,
            )
            synthetic = ProcessConfig(id=tool_zero.id, tool_id=tool_zero.id, name=tool_zero.name)
            resolved_both = ResolvedProcess.from_entities(synthetic, tool_zero, game)
            tool_cli_only = tool_zero.model_copy(update={"gui_exec_path": ""})
            resolved_cli_only = ResolvedProcess.from_entities(synthetic, tool_cli_only, game)

            launched_cmds: list[list[str]] = []

            def fake_popen(cmd, **kwargs):
                launched_cmds.append(list(cmd))
                return SimpleNamespace(pid=54321)

            with (
                patch("gab.services.process_launcher.process_monitor_service.find_existing_instance_pid", return_value=None),
                patch("gab.services.process_launcher.subprocess.Popen", side_effect=fake_popen),
            ):
                res_gui = launch_tool_client(resolved_both, fake_runner)
                res_cli = launch_tool_client(resolved_cli_only, fake_runner)

            self.assertTrue(res_gui["success"])
            self.assertTrue(res_cli["success"])
            self.assertEqual(os.path.normpath(launched_cmds[0][0]), os.path.normpath(str(gui_exe)))
            self.assertEqual(os.path.normpath(launched_cmds[1][0]), os.path.normpath(str(cli_exe)))


if __name__ == "__main__":
    unittest.main()
