# -*- coding: utf-8 -*-
"""
Milestone 0 后端 CRUD、级联清理、本地权限守护与适配器内置/覆盖契约单元测试
所有配置和文件系统修改均在临时隔离环境中完成并在 tearDown 完整还原。
"""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from gab.adapters.registry import AdapterRegistry, adapter_registry
from gab.api.server import app
from gab.core.config import config_manager
from gab.core.models import (
    GameEntry,
    ProcessConfig,
    ScheduleItem,
    SequenceStep,
    TaskQueueConfig,
    ToolEntry,
)
from gab.services.runner import runner_service
from gab.services.tool_manager import tool_manager


class TestManagedToolDeletionAndCascadeCleanup(unittest.TestCase):
    def setUp(self):
        self._orig_games = [g.model_copy(deep=True) for g in config_manager.config.games]
        self._orig_tools = [t.model_copy(deep=True) for t in config_manager.config.tools]
        self._orig_processes = [p.model_copy(deep=True) for p in config_manager.config.processes]
        self._orig_queues = [q.model_copy(deep=True) for q in config_manager.config.queues]
        self._orig_schedules = [s.model_copy(deep=True) for s in config_manager.config.schedules]
        self._orig_remote = config_manager.config.remote.model_copy(deep=True)
        self._save_patch = patch.object(config_manager, "save", return_value=None)
        self._save_patch.start()
        self._client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))

    def tearDown(self):
        config_manager.config.games = self._orig_games
        config_manager.config.tools = self._orig_tools
        config_manager.config.processes = self._orig_processes
        config_manager.config.queues = self._orig_queues
        config_manager.config.schedules = self._orig_schedules
        config_manager.config.remote = self._orig_remote
        self._save_patch.stop()

    def test_delete_tool_running_guard_and_cascade_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp:
            root_group = str(Path(tmp) / "SharedBot")
            root_other = str(Path(tmp) / "OtherBot")
            Path(root_group).mkdir()
            Path(root_other).mkdir()

            g1 = GameEntry(id="g_m0_1", name="GameOne")
            g2 = GameEntry(id="g_m0_2", name="GameTwo")
            t1 = ToolEntry(id="t_grp_1", game_id=g1.id, name="日常工具", root_dir=root_group)
            t2 = ToolEntry(id="t_grp_2", game_id=g1.id, name="周常工具", root_dir=root_group)
            t_other_game = ToolEntry(id="t_other_g", game_id=g2.id, name="他游同目录", root_dir=root_group)
            t_keep = ToolEntry(id="t_keep", game_id=g1.id, name="保留工具", root_dir=root_other)
            p1 = ProcessConfig(id="p_grp_1", tool_id=t1.id, name="日常流程")
            p2 = ProcessConfig(id="p_grp_2", tool_id=t2.id, name="周常流程")
            p_other = ProcessConfig(id="p_other_g", tool_id=t_other_game.id, name="他游流程")
            p_keep = ProcessConfig(id="p_keep", tool_id=t_keep.id, name="保留流程")

            q1 = TaskQueueConfig(
                id="q_m0",
                name="测试队列",
                steps=[
                    SequenceStep(step_id="s1", tool_id=p1.id),
                    SequenceStep(step_id="s2", tool_id=p2.id),
                    SequenceStep(step_id="s3", tool_id=p_keep.id),
                ],
            )
            sched_p1 = ScheduleItem(id="sc_p1", name="单跑p1", target_type="tool", target_id=p1.id)
            sched_p2 = ScheduleItem(id="sc_p2", name="单跑p2", target_type="tool", target_id=p2.id)
            sched_keep = ScheduleItem(id="sc_keep", name="单跑保留", target_type="tool", target_id=p_keep.id)
            sched_queue = ScheduleItem(id="sc_q", name="跑队列", target_type="queue", target_id=q1.id)

            config_manager.config.games = [g1, g2]
            config_manager.config.tools = [t1, t2, t_other_game, t_keep]
            config_manager.config.processes = [p1, p2, p_other, p_keep]
            config_manager.config.queues = [q1]
            config_manager.config.schedules = [sched_p1, sched_p2, sched_keep, sched_queue]

            # 1. 不存在的 tool_id 返回 404
            r_404 = self._client.delete("/api/tools/nonexistent_id")
            self.assertEqual(r_404.status_code, 404)

            # 2. 工具下任一流程运行中时返回 409 Conflict（包含运行中流程名，且不删除任何数据）
            with patch.object(runner_service, "is_tool_running", side_effect=lambda pid: pid == p2.id):
                r_409 = self._client.delete(f"/api/tools/{t2.id}")
            self.assertEqual(r_409.status_code, 409)
            self.assertIn("周常流程", r_409.json()["detail"])
            self.assertEqual(len(config_manager.config.tools), 4)
            self.assertEqual(len(config_manager.config.processes), 4)
            self.assertEqual(len(config_manager.config.queues[0].steps), 3)
            self.assertEqual(len(config_manager.config.schedules), 4)

            # 3. 工具下属全部流程空闲时，原子删除该工具本体并级联清理下属流程、队列与定时引用
            with patch.object(runner_service, "is_tool_running", return_value=False):
                r_ok = self._client.delete(f"/api/tools/{t2.id}")
            self.assertEqual(r_ok.status_code, 200)
            body = r_ok.json()
            self.assertTrue(body["success"])
            self.assertEqual(body["deleted_tool_ids"], [t2.id])
            self.assertEqual(body["deleted_process_ids"], [p2.id])
            self.assertEqual(body["removed_queue_steps"], 1)
            self.assertEqual(body["removed_schedules"], 1)

            remaining_tool_ids = {t.id for t in config_manager.config.tools}
            self.assertEqual(remaining_tool_ids, {t1.id, t_other_game.id, t_keep.id})
            self.assertEqual([p.id for p in config_manager.config.processes], [p1.id, p_other.id, p_keep.id])
            self.assertEqual([s.tool_id for s in config_manager.config.queues[0].steps], [p1.id, p_keep.id])
            remaining_sched_ids = {s.id for s in config_manager.config.schedules}
            self.assertEqual(remaining_sched_ids, {sched_p1.id, sched_keep.id, sched_queue.id})

    def test_delete_standalone_zero_process_tool(self):
        t_solo_a = ToolEntry(id="t_solo_a", game_id="g_solo", name="独立A", root_dir="")
        t_solo_b = ToolEntry(id="t_solo_b", game_id="g_solo", name="独立B", root_dir="")
        config_manager.config.tools = [t_solo_a, t_solo_b]
        config_manager.config.processes = []
        config_manager.config.queues = []
        config_manager.config.schedules = []

        res = tool_manager.delete_tool(t_solo_a.id, is_process_running=lambda _: False)
        self.assertTrue(res["success"])
        self.assertEqual(res["deleted_tool_ids"], [t_solo_a.id])
        self.assertEqual(res["deleted_process_ids"], [])
        self.assertEqual([t.id for t in config_manager.config.tools], [t_solo_b.id])

    def test_delete_tool_cascades_queue_steps_and_orphan_schedules(self):
        t1 = ToolEntry(id="t_del_1", name="DelTool1")
        t2 = ToolEntry(id="t_del_2", name="KeepTool2")
        p1 = ProcessConfig(id="p_del_1", tool_id=t1.id, name="DelFlow1")
        p2 = ProcessConfig(id="p_del_2", tool_id=t2.id, name="KeepFlow2")
        q1 = TaskQueueConfig(
            id="q_del",
            name="Q",
            steps=[
                SequenceStep(step_id="st1", tool_id=p1.id),
                SequenceStep(step_id="st2", tool_id=p2.id),
            ],
        )
        sc1 = ScheduleItem(id="sc_del_1", name="S1", target_type="tool", target_id=p1.id)
        sc2 = ScheduleItem(id="sc_keep_2", name="S2", target_type="tool", target_id=p2.id)
        sc_q = ScheduleItem(id="sc_q_del", name="SQ", target_type="queue", target_id=q1.id)

        config_manager.config.tools = [t1, t2]
        config_manager.config.processes = [p1, p2]
        config_manager.config.queues = [q1]
        config_manager.config.schedules = [sc1, sc2, sc_q]

        self.assertTrue(config_manager.delete_tool(t1.id))
        self.assertEqual([t.id for t in config_manager.config.tools], [t2.id])
        self.assertEqual([p.id for p in config_manager.config.processes], [p2.id])
        self.assertEqual([s.tool_id for s in config_manager.config.queues[0].steps], [p2.id])
        self.assertEqual({s.id for s in config_manager.config.schedules}, {sc2.id, sc_q.id})
        self.assertFalse(config_manager.delete_tool("no_such_tool"))

    def test_delete_game_running_guard_and_cascade_cleanup(self):
        g_target = GameEntry(id="g_del", name="待删游戏")
        g_keep = GameEntry(id="g_keep", name="保留游戏")
        t_a = ToolEntry(id="t_ga", game_id=g_target.id, name="自动清体工具")
        t_b = ToolEntry(id="t_gb", game_id=g_target.id, name="自动抽卡工具")
        t_keep = ToolEntry(id="t_gk", game_id=g_keep.id, name="其他工具")
        p_a = ProcessConfig(id="p_ga", tool_id=t_a.id, name="自动清体")
        p_b = ProcessConfig(id="p_gb", tool_id=t_b.id, name="自动抽卡")
        p_k = ProcessConfig(id="p_gk", tool_id=t_keep.id, name="其他流程")
        q1 = TaskQueueConfig(
            id="q_gdel",
            name="Q",
            steps=[
                SequenceStep(step_id="sg1", tool_id=p_a.id),
                SequenceStep(step_id="sg2", tool_id=p_b.id),
                SequenceStep(step_id="sg3", tool_id=p_k.id),
            ],
        )
        sc_a = ScheduleItem(id="sc_ga", name="SA", target_type="tool", target_id=p_a.id)
        sc_b = ScheduleItem(id="sc_gb", name="SB", target_type="tool", target_id=p_b.id)
        sc_k = ScheduleItem(id="sc_gk", name="SK", target_type="tool", target_id=p_k.id)
        sc_q = ScheduleItem(id="sc_gq", name="SQ", target_type="queue", target_id=q1.id)

        config_manager.config.games = [g_target, g_keep]
        config_manager.config.tools = [t_a, t_b, t_keep]
        config_manager.config.processes = [p_a, p_b, p_k]
        config_manager.config.queues = [q1]
        config_manager.config.schedules = [sc_a, sc_b, sc_k, sc_q]

        # 关联流程运行中时，delete_tools=true 必须返回 409 Conflict 且不修改配置
        with patch.object(runner_service, "is_tool_running", side_effect=lambda pid: pid == p_a.id):
            r_409 = self._client.delete(f"/api/games/{g_target.id}", params={"delete_tools": "true"})
        self.assertEqual(r_409.status_code, 409)
        self.assertIn("自动清体", r_409.json()["detail"])
        self.assertIsNotNone(config_manager.get_game(g_target.id))
        self.assertEqual(len(config_manager.config.tools), 3)
        self.assertEqual(len(config_manager.config.schedules), 4)

        # 全部关联流程空闲时，delete_tools=true 级联清理工具、流程、队列步骤与孤儿单工具定时计划
        with patch.object(runner_service, "is_tool_running", return_value=False):
            r_ok = self._client.delete(f"/api/games/{g_target.id}", params={"delete_tools": "true"})
        self.assertEqual(r_ok.status_code, 200)
        self.assertTrue(r_ok.json()["success"])
        self.assertIsNone(config_manager.get_game(g_target.id))
        self.assertEqual([t.id for t in config_manager.config.tools], [t_keep.id])
        self.assertEqual([p.id for p in config_manager.config.processes], [p_k.id])
        self.assertEqual([s.tool_id for s in config_manager.config.queues[0].steps], [p_k.id])
        self.assertEqual({s.id for s in config_manager.config.schedules}, {sc_k.id, sc_q.id})

    def test_delete_game_unbind_only_preserves_tools_and_schedules(self):
        g_unbind = GameEntry(id="g_unbind", name="解绑游戏")
        t_u = ToolEntry(id="t_u", game_id=g_unbind.id, name="解绑工具")
        p_u = ProcessConfig(id="p_u", tool_id=t_u.id, name="解绑流程")
        sc_u = ScheduleItem(id="sc_u", name="SU", target_type="tool", target_id=p_u.id)
        config_manager.config.games = [g_unbind]
        config_manager.config.tools = [t_u]
        config_manager.config.processes = [p_u]
        config_manager.config.schedules = [sc_u]

        with patch.object(runner_service, "is_tool_running", return_value=True):
            r_ok = self._client.delete(f"/api/games/{g_unbind.id}", params={"delete_tools": "false"})
        self.assertEqual(r_ok.status_code, 200)
        self.assertTrue(r_ok.json()["success"])
        self.assertIsNone(config_manager.get_game(g_unbind.id))
        self.assertEqual(len(config_manager.config.tools), 1)
        self.assertEqual(config_manager.config.tools[0].game_id, "")
        self.assertEqual(len(config_manager.config.processes), 1)
        self.assertEqual(len(config_manager.config.schedules), 1)

    def test_emulator_window_endpoint_requires_local_request(self):
        config_manager.config.remote.enabled = True
        config_manager.config.remote.require_pin = False

        remote_client = TestClient(app, base_url="http://192.168.1.88", client=("192.168.1.88", 50000))
        r_remote = remote_client.post(
            "/api/games/test-emulator-window",
            json={"name": "RemoteTest", "emulator_dir": "", "emulator_index": 0},
        )
        self.assertEqual(r_remote.status_code, 403)

        with patch(
            "gab.services.emulator_window_inspector.test_emulator_window_launch",
            return_value={"success": True, "found": True, "message": "ok"},
        ):
            r_local = self._client.post(
                "/api/games/test-emulator-window",
                json={"name": "LocalTest", "emulator_dir": "", "emulator_index": 0},
            )
        self.assertEqual(r_local.status_code, 200)
        self.assertTrue(r_local.json()["success"])


class TestAdapterBuiltinOverrideAndDeleteContract(unittest.TestCase):
    def test_shipped_specs_marked_builtin_and_not_deletable_by_default(self):
        adapter_registry.reload()
        client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))

        r_list = client.get("/api/adapters")
        self.assertEqual(r_list.status_code, 200)
        by_id = {item["adapter_id"]: item for item in r_list.json()["adapters"]}

        self.assertIn("generic", by_id)
        self.assertTrue(by_id["generic"]["is_builtin"])
        self.assertFalse(by_id["generic"]["is_deletable"])
        self.assertEqual(by_id["generic"]["delete_action"], "none")
        self.assertEqual(by_id["generic"]["source_layer"], "builtin")

        # 主仓不再硬编码捆绑第三方游戏适配器（已迁出至独立仓库 GameAutomationBox-Adapters）
        for migrated in ("maafgo", "maafgo_battle_editor", "maagf2", "zzzauto"):
            self.assertFalse((adapter_registry.specs_dir / f"{migrated}.yml").exists())

        r_detail = client.get("/api/adapters/generic")
        self.assertEqual(r_detail.status_code, 200)
        detail = r_detail.json()["adapter"]
        self.assertTrue(detail["is_builtin"])
        self.assertIn("is_user_override", detail)
        self.assertIn("is_deletable", detail)
        self.assertIn("delete_action", detail)
        self.assertIn("_raw_yaml", detail)
        self.assertIn("_file_path", detail)

    def test_dual_layer_builtin_override_and_custom_delete_consistency(self):
        with tempfile.TemporaryDirectory() as tmp:
            builtin_dir = Path(tmp) / "builtin_specs"
            user_dir = Path(tmp) / "user_specs"
            builtin_dir.mkdir(parents=True)
            user_dir.mkdir(parents=True)

            (builtin_dir / "shipped_tool.yml").write_text(
                "adapter_id: shipped_tool\nname: Shipped Builtin\n",
                encoding="utf-8",
            )
            iso_reg = AdapterRegistry(specs_dir=builtin_dir, user_specs_dir=user_dir)
            client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))

            with patch("gab.api.routers.adapters.adapter_registry", iso_reg):
                # 1. generic 与内置 shipped_tool 均不可删除
                r_list_1 = client.get("/api/adapters")
                self.assertEqual(r_list_1.status_code, 200)
                items_1 = {a["adapter_id"]: a for a in r_list_1.json()["adapters"]}

                self.assertTrue(items_1["generic"]["is_builtin"])
                self.assertFalse(items_1["generic"]["is_user_override"])
                self.assertFalse(items_1["generic"]["is_deletable"])
                self.assertEqual(items_1["generic"]["delete_action"], "none")
                self.assertEqual(client.delete("/api/adapters/generic").status_code, 400)

                self.assertTrue(items_1["shipped_tool"]["is_builtin"])
                self.assertFalse(items_1["shipped_tool"]["is_user_override"])
                self.assertFalse(items_1["shipped_tool"]["is_deletable"])
                self.assertEqual(items_1["shipped_tool"]["delete_action"], "none")
                self.assertEqual(client.delete("/api/adapters/shipped_tool").status_code, 400)

                # 2. 用户覆盖 shipped_tool 后：is_builtin=True, is_user_override=True, is_deletable=True, delete_action="reset"
                r_override = client.post(
                    "/api/adapters/shipped_tool",
                    json={"raw_yaml": "adapter_id: shipped_tool\nname: User Overridden\n"},
                )
                self.assertEqual(r_override.status_code, 200)
                ov_detail = r_override.json()["adapter"]
                self.assertEqual(ov_detail["name"], "User Overridden")
                self.assertTrue(ov_detail["is_builtin"])
                self.assertTrue(ov_detail["is_user_override"])
                self.assertTrue(ov_detail["is_deletable"])
                self.assertEqual(ov_detail["delete_action"], "reset")

                r_list_2 = client.get("/api/adapters")
                items_2 = {a["adapter_id"]: a for a in r_list_2.json()["adapters"]}
                self.assertTrue(items_2["shipped_tool"]["is_builtin"])
                self.assertTrue(items_2["shipped_tool"]["is_user_override"])
                self.assertTrue(items_2["shipped_tool"]["is_deletable"])
                self.assertEqual(items_2["shipped_tool"]["delete_action"], "reset")

                # 3. 删除覆盖层 -> 200，action="reset"，恢复为内置默认；二次删除回到 400
                r_reset = client.delete("/api/adapters/shipped_tool")
                self.assertEqual(r_reset.status_code, 200)
                reset_body = r_reset.json()
                self.assertTrue(reset_body["success"])
                self.assertEqual(reset_body["action"], "reset")
                self.assertEqual(reset_body["adapter"]["name"], "Shipped Builtin")
                self.assertTrue(reset_body["adapter"]["is_builtin"])
                self.assertFalse(reset_body["adapter"]["is_user_override"])
                self.assertFalse(reset_body["adapter"]["is_deletable"])
                self.assertEqual(reset_body["adapter"]["delete_action"], "none")
                self.assertEqual(client.delete("/api/adapters/shipped_tool").status_code, 400)

                # 4. 纯用户自定义适配器：is_builtin=False, is_user_override=False, is_deletable=True, delete_action="delete"
                r_custom = client.post(
                    "/api/adapters/my_custom_ad",
                    json={"raw_yaml": "adapter_id: my_custom_ad\nname: Custom Adapter\n"},
                )
                self.assertEqual(r_custom.status_code, 200)
                custom_detail = r_custom.json()["adapter"]
                self.assertFalse(custom_detail["is_builtin"])
                self.assertFalse(custom_detail["is_user_override"])
                self.assertTrue(custom_detail["is_deletable"])
                self.assertEqual(custom_detail["delete_action"], "delete")

                r_del_custom = client.delete("/api/adapters/my_custom_ad")
                self.assertEqual(r_del_custom.status_code, 200)
                del_body = r_del_custom.json()
                self.assertTrue(del_body["success"])
                self.assertEqual(del_body["action"], "delete")
                self.assertIsNone(del_body["adapter"])
                self.assertEqual(client.get("/api/adapters/my_custom_ad").status_code, 404)


if __name__ == "__main__":
    unittest.main()
