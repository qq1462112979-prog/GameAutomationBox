# -*- coding: utf-8 -*-
"""
第三方自动化工具探测与配置解析器 (Tool Inspector & Adapter)
针对用户本地实际环境深度定制适配：
1. MaaFgo (J:\\leidian\\MaaFgo, MXU 架构 + interface_version 2):
   - 解析 interface.json 的 import 链、i18n/zh_cn.json 翻译表、tasks/*.json 全部任务定义
   - 直接读取与修改 tasks/preset/default.json (预设任务序列: default/daily_event/battle_only/story/daily_training)
   - 直接读取与修改 config/mxu-MaaFgo.json (MXU 实际运行实例 instances[].tasks 任务序列开关与顺序，支持将 preset 一键同步到运行实例)
   - 自动配置无头/自启动命令：MaaFgo.exe --autostart -i "默认设置" --quit-after-run
   - 对接 MXU 内置 Web 服务 (12701 端口) 与 编队与战斗编辑器 (18765 端口)
2. ZZZAuto (Z:\\zzzauto, ZenlessZoneZero-OneDragon 绝区零一条龙):
   - 直接读取与修改 config/01/one_dragon_app.yml (一条龙任务序列 app_order 与启用列表 app_run_list)
   - 直接读取与修改 config/one_dragon.yml (实例列表与完成后动作 after_done)
   - 自动配置一条龙命令：OneDragon-Launcher.exe -o -c
"""

import os
import ast
import glob
import json
import re
import string
import subprocess
import uuid
from pathlib import Path
from typing import Dict, Any, List, Optional
import yaml

from gab.core.models import ToolType, UpdateMethod


# 绝区零一条龙 (OneDragon) 内置子任务元数据默认表 (同时支持动态扫描 src/zzz_od/application/**/*const.py)
# 注意：DEFAULT_GROUP = True 的应用才会出现在一条龙主序列界面；scratch_card / trigrams_collection 等为 INTERNAL_APP (由 daily_signin 内部调用)
ZZZ_ONEDRAGON_DEFAULT_META: Dict[str, Dict[str, Any]] = {
    "daily_signin": {"label": "每日签到", "default_group": True, "internal_app": False, "priority": 300},
    "random_play": {"label": "录像店营业", "default_group": True, "internal_app": False, "priority": 400},
    "coffee": {"label": "咖啡店", "default_group": True, "internal_app": False, "priority": 500},
    "charge_plan": {"label": "体力刷本", "default_group": True, "internal_app": False, "priority": 600},
    "redemption_code": {"label": "兑换码", "default_group": True, "internal_app": False, "priority": 100},
    "city_fund": {"label": "丽都城募", "default_group": True, "internal_app": False, "priority": 800},
    "ridu_weekly": {"label": "丽都周纪 (领奖励)", "default_group": True, "internal_app": False, "priority": 900},
    "engagement_reward": {"label": "活跃度奖励", "default_group": True, "internal_app": False, "priority": 700},
    "email": {"label": "邮件", "default_group": True, "internal_app": False, "priority": 200},
    "lost_void": {"label": "迷失之地", "default_group": True, "internal_app": False, "priority": 1110},
    "suibian_temple": {"label": "随便观", "default_group": True, "internal_app": False, "priority": 1400},
    "notorious_hunt": {"label": "恶名狩猎", "default_group": True, "internal_app": False, "priority": 1000},
    "shiyu_defense": {"label": "式舆防卫战", "default_group": True, "internal_app": False, "priority": 1210},
    "drive_disc_dismantle": {"label": "驱动盘拆解", "default_group": True, "internal_app": False, "priority": 1700},
    "life_on_line": {"label": "真·拿命验收[即将移除请转插件]", "default_group": True, "internal_app": False, "priority": 1600},
    "notify": {"label": "通知", "default_group": True, "internal_app": False, "priority": 3000},
    "world_patrol": {"label": "锄大地", "default_group": True, "internal_app": False, "priority": 1500},
    "withered_domain": {"label": "枯萎之都", "default_group": True, "internal_app": False, "priority": 1120},
    "intel_board": {"label": "情报板", "default_group": True, "internal_app": False, "priority": 1300},
    # 内部子应用 (DEFAULT_GROUP = False，保留在 _group.yml 中但不作为独立一条龙主卡片显示)
    "scratch_card": {"label": "刮刮卡", "default_group": False, "internal_app": True, "priority": 310},
    "trigrams_collection": {"label": "卦象集录", "default_group": False, "internal_app": True, "priority": 320},
    "hou_hou_bakery": {"label": "吼吼饼铺", "default_group": False, "internal_app": True, "priority": 330},
}

ZZZ_ONEDRAGON_APP_NAMES: Dict[str, str] = {
    k: v["label"] for k, v in ZZZ_ONEDRAGON_DEFAULT_META.items()
}


class ToolInspector:
    """智能探测与深度读写 MaaFgo / ZZZAuto / 通用 MAA 工具配置"""

    @staticmethod
    def detect_zzz_version(root_dir: str, launcher_path: Optional[str] = None) -> Dict[str, str]:
        """
        精确解析 ZZZAuto (ZenlessZoneZero-OneDragon) 启动器版本与代码 Commit。
        结合官网规范 (https://one-dragon.com/zzz/zh/home.html)：
        1. 启动器版本：运行 OneDragon-Launcher.exe --version -> 解析 'v2.6.1'
        2. 代码版本：读取 .git/HEAD -> 解析当前 commit SHA (如 '3cbeda9')
        """
        launcher_ver = ""
        commit_sha = ""

        # 1. 检测启动器版本号 (通过 --version 参数)
        candidates = []
        if launcher_path and os.path.exists(launcher_path):
            candidates.append(launcher_path)
        for name in ["OneDragon-Launcher.exe", "OneDragon-RuntimeLauncher.exe"]:
            p = os.path.join(root_dir, name)
            if p not in candidates and os.path.exists(p):
                candidates.append(p)

        for exe in candidates:
            try:
                res = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=3, encoding="utf-8")
                out = (res.stdout or "").strip()
                m = re.search(r"v?(\d+\.\d+\.\d+)", out)
                if m:
                    launcher_ver = "v" + m.group(1)
                    break
                elif out:
                    launcher_ver = out.rsplit(maxsplit=1)[-1]
                    break
            except Exception:
                pass

        # 2. 读取本地 Git 提交哈希
        head_path = os.path.join(root_dir, ".git", "HEAD")
        if os.path.exists(head_path):
            try:
                with open(head_path, "r", encoding="utf-8") as f:
                    ref = f.read().strip()
                if ref.startswith("ref:"):
                    ref_rel = ref[4:].strip().replace("/", os.sep)
                    ref_path = os.path.join(root_dir, ".git", ref_rel)
                    if os.path.exists(ref_path):
                        with open(ref_path, "r", encoding="utf-8") as rf:
                            commit_sha = rf.read().strip()[:7]
                    else:
                        packed = os.path.join(root_dir, ".git", "packed-refs")
                        if os.path.exists(packed):
                            with open(packed, "r", encoding="utf-8", errors="ignore") as pf:
                                for pline in pf:
                                    if ref[4:].strip() in pline:
                                        commit_sha = pline.split()[0][:7]
                                        break
                elif len(ref) >= 7:
                    commit_sha = ref[:7]
            except Exception:
                pass

        if not launcher_ver:
            # 兜底：尝试从 project.yml 或 version.py 读取
            v_py = os.path.join(root_dir, "src", "one_dragon", "version.py")
            if os.path.exists(v_py):
                try:
                    with open(v_py, "r", encoding="utf-8") as vf:
                        m = re.search(r'__version__\s*=\s*["\']([^"\']+)["\']', vf.read())
                        if m:
                            launcher_ver = "v" + m.group(1) if not m.group(1).startswith("v") else m.group(1)
                except Exception:
                    pass

        disp = launcher_ver or "v2.6.1"
        return {
            "launcher_version": launcher_ver or "v2.6.1",
            "commit_version": commit_sha,
            "display_version": f"{disp} ({commit_sha})" if commit_sha else disp,
            "official_website": "https://one-dragon.com/zzz/zh/home.html",
            "github_repo": "OneDragon-Anything/ZenlessZoneZero-OneDragon"
        }

    @staticmethod
    def inspect_directory(root_dir: str) -> Dict[str, Any]:
        """给定本地文件夹路径，自动探测工具类型、可执行文件、参数、日志路径与版本号"""
        root_dir = os.path.abspath(root_dir.strip('"').strip("'"))
        if not os.path.exists(root_dir):
            return {"valid": False, "error": f"目录不存在: {root_dir}"}

        if os.path.isfile(root_dir):
            root_dir = os.path.dirname(root_dir)

        try:
            files_in_root = os.listdir(root_dir)
        except Exception as e:
            return {"valid": False, "error": f"无法访问目录: {e}"}

        files_lower = {f.lower(): f for f in files_in_root}

        result: Dict[str, Any] = {
            "valid": True,
            "root_dir": root_dir,
            "tool_type": ToolType.CUSTOM,
            "name": os.path.basename(root_dir),
            "game_name": "未知游戏",
            "cli_exec_path": "",
            "cli_args": "",
            "gui_exec_path": "",
            "gui_args": "",
            "web_ui_url": "",
            "web_ui_start_cmd": "",
            "external_log_path": "",
            "github_repo": "",
            "update_method": UpdateMethod.GITHUB_RELEASE,
            "current_version": "未知",
            "game_process_names": [],
            "detected_features": []
        }

        # -----------------------------------------------------------------
        # 1. 检测绝区零一条龙 (ZenlessZoneZero-OneDragon) 或 zzzAuto
        # -----------------------------------------------------------------
        onedragon_rt = files_lower.get("onedragon-runtimelauncher.exe")
        onedragon_launcher = files_lower.get("onedragon-launcher.exe")
        zzz_ahk_or_exe = (
            files_lower.get("zzzauto.exe")
            or files_lower.get("zzzauto.ahk")
            or files_lower.get("zzz.exe")
        )

        if onedragon_rt or onedragon_launcher or "zenlesszonezero" in root_dir.lower() or "zzz" in root_dir.lower():
            if onedragon_rt or onedragon_launcher:
                result["tool_type"] = ToolType.ZZZAUTO
                result["name"] = "ZZZAuto (绝区零一条龙)"
                result["game_name"] = "绝区零 (Zenless Zone Zero)"
                cli_exe = onedragon_rt or onedragon_launcher
                gui_exe = onedragon_launcher or onedragon_rt
                result["cli_exec_path"] = os.path.join(root_dir, cli_exe)
                result["cli_args"] = "-o -c"
                result["gui_exec_path"] = os.path.join(root_dir, gui_exe)
                result["gui_args"] = ""
                result["github_repo"] = "OneDragon-Anything/ZenlessZoneZero-OneDragon"
                result["update_method"] = UpdateMethod.GITHUB_RELEASE

                # 探测真实版本号与 Commit
                ver_info = ToolInspector.detect_zzz_version(root_dir, result["gui_exec_path"])
                result["current_version"] = ver_info["launcher_version"]

                result["game_process_names"] = ["ZenlessZoneZero.exe"]
                result["detected_features"].append(f"检测到 OneDragon 启动器 (启动器版本: {ver_info['display_version']})")
                result["detected_features"].append("项目官网与文档: https://one-dragon.com/zzz/zh/home.html")
                result["detected_features"].append("一条龙自动化参数已就绪: -o -c")

                result["external_log_path"] = ".log/log.txt"
                for log_candidate in [".log/log.txt", ".log/app.log", "log.txt", "log/app.log"]:
                    full_log = os.path.join(root_dir, log_candidate)
                    if os.path.exists(full_log):
                        result["external_log_path"] = log_candidate
                        break
                cli_meta = ToolInspector.inspect_cli_options(exec_path=result["cli_exec_path"], tool_type="zzzauto", root_dir=root_dir)
                result["cli_presets"] = cli_meta.get("presets", [])
                result["cli_options"] = cli_meta.get("options", [])
                return result

            elif zzz_ahk_or_exe:
                result["tool_type"] = ToolType.ZZZAUTO
                result["name"] = "zzzAuto (绝区零脚本)"
                result["game_name"] = "绝区零 (Zenless Zone Zero)"
                result["cli_exec_path"] = os.path.join(root_dir, zzz_ahk_or_exe)
                result["gui_exec_path"] = os.path.join(root_dir, zzz_ahk_or_exe)
                result["github_repo"] = "UCPr251/zzzAuto"
                result["game_process_names"] = ["ZenlessZoneZero.exe"]
                result["detected_features"].append(f"检测到绝区零自动化程序: {zzz_ahk_or_exe}")
                cli_meta = ToolInspector.inspect_cli_options(exec_path=result["cli_exec_path"], tool_type="zzzauto", root_dir=root_dir)
                result["cli_presets"] = cli_meta.get("presets", [])
                result["cli_options"] = cli_meta.get("options", [])
                return result

        # -----------------------------------------------------------------
        # 2. 检测 MaaFramework 系列项目 (MaaFgo MXU 或其他通用 MAA 二游项目)
        # -----------------------------------------------------------------
        interface_path = os.path.join(root_dir, "interface.json")
        has_interface = os.path.exists(interface_path)
        maa_pi_cli = files_lower.get("maapicli.exe")
        mxu_exe = files_lower.get("maafgo.exe") or files_lower.get("mxu.exe")
        mfa_exe = files_lower.get("mfaavalonia.exe") or files_lower.get("mfawpf.exe")

        if has_interface or maa_pi_cli or mxu_exe or mfa_exe:
            interface_data = {}
            if has_interface:
                try:
                    with open(interface_path, "r", encoding="utf-8") as f:
                        interface_data = json.load(f)
                except Exception:
                    pass

            proj_name = interface_data.get("name", "") or os.path.basename(root_dir)
            proj_version = interface_data.get("version", "未知")
            result["current_version"] = proj_version

            is_fgo = (
                "fgo" in proj_name.lower()
                or "fgo" in root_dir.lower()
                or any("编队" in f or "fgo" in f.lower() for f in files_in_root)
            )

            if is_fgo:
                result["tool_type"] = ToolType.MAAFGO
                result["name"] = "MaaFgo (FGO 自动化助手)"
                result["game_name"] = "命运-冠位指定 (FGO)"
                result["github_repo"] = "xlxyvergil/MaaFgo"
                result["detected_features"].append(f"检测到 MaaFgo 项目 (版本: {proj_version})")
            else:
                result["tool_type"] = ToolType.MAA_GENERIC
                result["name"] = proj_name
                result["game_name"] = f"MAA 项目 ({proj_name})"
                result["detected_features"].append(f"检测到通用 MaaFramework 项目: {proj_name} (版本: {proj_version})")

            # 读取 MXU 配置文件 config/mxu-MaaFgo.json 中的默认活动实例名
            active_instance_name = "默认设置"
            mxu_cfg_path = os.path.join(root_dir, "config", f"mxu-{proj_name}.json")
            if not os.path.exists(mxu_cfg_path):
                mxu_cfg_path = os.path.join(root_dir, "config", "mxu-MaaFgo.json")
            if os.path.exists(mxu_cfg_path):
                try:
                    with open(mxu_cfg_path, "r", encoding="utf-8") as f:
                        mxu_data = json.load(f)
                    last_id = mxu_data.get("lastActiveInstanceId")
                    instances = mxu_data.get("instances", [])
                    if instances:
                        active_instance_name = instances[0].get("name", "默认设置")
                        for inst in instances:
                            if inst.get("id") == last_id:
                                active_instance_name = inst.get("name", active_instance_name)
                                break
                except Exception:
                    pass

            gui_candidate = mxu_exe or mfa_exe
            if gui_candidate:
                result["gui_exec_path"] = os.path.join(root_dir, gui_candidate)
                result["gui_args"] = ""
                result["detected_features"].append(f"检测到 MXU/GUI 客户端: {gui_candidate}")

            if maa_pi_cli:
                result["cli_exec_path"] = os.path.join(root_dir, maa_pi_cli)
                result["cli_args"] = "-d"
                result["detected_features"].append("检测到 MaaPiCli.exe (-d)")
            elif gui_candidate:
                result["cli_exec_path"] = os.path.join(root_dir, gui_candidate)
                result["cli_args"] = f'--autostart -i "{active_instance_name}" --quit-after-run'
                result["detected_features"].append(
                    f'已自动配置 MXU 自启动序列参数: --autostart -i "{active_instance_name}" --quit-after-run'
                )

            # 检测 MaaFgo 编队编辑器 (默认端口 18765)
            for f in files_in_root:
                if ("编队" in f or "editor" in f.lower()) and f.lower().endswith((".cmd", ".bat", ".exe", ".py")):
                    result["web_ui_start_cmd"] = os.path.join(root_dir, f)
                    result["web_ui_url"] = "http://127.0.0.1:18765"
                    result["detected_features"].append(f"检测到本地 Web 编队编辑器: {f} (端口 18765)")
                    break

            result["external_log_path"] = "debug/mxu-tauri.log"
            for log_candidate in ["debug/mxu-tauri.log", "debug/maafw.log", "debug/maa.log"]:
                if os.path.exists(os.path.join(root_dir, log_candidate)):
                    result["external_log_path"] = log_candidate
                    break
            cli_meta = ToolInspector.inspect_cli_options(exec_path=result.get("cli_exec_path") or result.get("gui_exec_path"), tool_type="maafgo" if is_fgo else "maa_generic", root_dir=root_dir)
            result["cli_presets"] = cli_meta.get("presets", [])
            result["cli_options"] = cli_meta.get("options", [])
            return result

        # -----------------------------------------------------------------
        # 3. 通用自定义脚本探测
        # -----------------------------------------------------------------
        exes = [f for f in files_in_root if f.lower().endswith(".exe") and "unins" not in f.lower()]
        pys = [f for f in files_in_root if f.lower().endswith(".py") and f.lower() in ("main.py", "app.py", "run.py")]
        if exes:
            result["cli_exec_path"] = os.path.join(root_dir, exes[0])
            result["gui_exec_path"] = os.path.join(root_dir, exes[0])
            result["detected_features"].append(f"检测到可执行程序: {exes[0]}")
        elif pys:
            result["cli_exec_path"] = os.path.join(root_dir, pys[0])
            result["detected_features"].append(f"检测到 Python 入口脚本: {pys[0]}")

        cli_meta = ToolInspector.inspect_cli_options(exec_path=result.get("cli_exec_path") or result.get("gui_exec_path"), tool_type="custom", root_dir=root_dir)
        result["cli_presets"] = cli_meta.get("presets", [])
        result["cli_options"] = cli_meta.get("options", [])
        return result

    @staticmethod
    def auto_discover_on_drives() -> List[Dict[str, Any]]:
        """自动扫描本地磁盘，发现已安装的 MaaFgo、ZenlessZoneZero-OneDragon、zzzAuto 或其他 MAA 工具"""
        discovered: List[Dict[str, Any]] = []
        seen_dirs = set()

        candidate_roots: List[str] = []
        user_profile = os.environ.get("USERPROFILE", "")
        if user_profile:
            for sub in ["Desktop", "Downloads", "Documents"]:
                p = os.path.join(user_profile, sub)
                if os.path.exists(p):
                    candidate_roots.append(p)

        for drive_letter in string.ascii_uppercase:
            drive = f"{drive_letter}:\\"
            if os.path.exists(drive):
                candidate_roots.append(drive)

        skip_names = {
            "windows", "program files", "program files (x86)", "programdata",
            "$recycle.bin", "system volume information", "appdata", "node_modules", ".git"
        }

        def check_is_target_folder(folder_path: str) -> bool:
            try:
                names_lower = {x.lower() for x in os.listdir(folder_path)}
            except Exception:
                return False
            markers = {
                "interface.json",
                "maapicli.exe",
                "onedragon-runtimelauncher.exe",
                "onedragon-launcher.exe",
                "zzzauto.exe",
                "zzzauto.ahk",
                "mxu.exe",
                "mfaavalonia.exe"
            }
            return bool(names_lower & markers)

        for root in candidate_roots:
            try:
                lvl1_items = os.scandir(root)
            except Exception:
                continue

            for entry1 in lvl1_items:
                if not entry1.is_dir(follow_symlinks=False):
                    continue
                if entry1.name.lower() in skip_names or entry1.name.startswith("."):
                    continue

                p1 = os.path.abspath(entry1.path)
                if p1 not in seen_dirs and check_is_target_folder(p1):
                    seen_dirs.add(p1)
                    info = ToolInspector.inspect_directory(p1)
                    if info.get("valid"):
                        discovered.append(info)
                    continue

                try:
                    lvl2_items = os.scandir(p1)
                except Exception:
                    continue
                for entry2 in lvl2_items:
                    if not entry2.is_dir(follow_symlinks=False):
                        continue
                    if entry2.name.lower() in skip_names or entry2.name.startswith("."):
                        continue
                    p2 = os.path.abspath(entry2.path)
                    if p2 not in seen_dirs and check_is_target_folder(p2):
                        seen_dirs.add(p2)
                        info = ToolInspector.inspect_directory(p2)
                        if info.get("valid"):
                            discovered.append(info)

        return discovered

    # =========================================================================
    # MaaFgo 深度适配：解析 tasks/preset/default.json + tasks/*.json + config/mxu-MaaFgo.json
    # =========================================================================
    @staticmethod
    def read_maa_settings(root_dir: str) -> Dict[str, Any]:
        """
        深度读取 MaaFgo (MXU 架构) 的全部任务序列配置：
        1. tasks/preset/default.json 中的预设任务序列 (default 日常戴冠战、daily_event 日常活动、battle_only 纯战斗、story 清主线、daily_training 日常养成)
        2. interface.json 及其 import 链中 tasks/*.json 定义的所有可用任务
        3. config/mxu-MaaFgo.json 中当前激活实例 (如 "默认设置") 的实际执行任务列表 instances[].tasks
        """
        if not root_dir or not os.path.exists(root_dir):
            return {"supported": False, "reason": "工具根目录未配置或不存在"}

        interface_path = os.path.join(root_dir, "interface.json")
        if not os.path.exists(interface_path):
            return {"supported": False, "reason": "未在目录中找到 interface.json"}

        try:
            with open(interface_path, "r", encoding="utf-8") as f:
                interface_data = json.load(f)
        except Exception as e:
            return {"supported": False, "reason": f"读取 interface.json 失败: {e}"}

        # 1. 读取 i18n/zh_cn.json 翻译表 (用于将 $preset.default.label 解析为 "日常戴冠战")
        i18n_map: Dict[str, str] = {}
        zh_path = os.path.join(root_dir, "i18n", "zh_cn.json")
        if os.path.exists(zh_path):
            try:
                with open(zh_path, "r", encoding="utf-8") as f:
                    i18n_map = json.load(f)
            except Exception:
                pass

        def resolve_i18n(val: str) -> str:
            if isinstance(val, str) and val.startswith("$"):
                key = val[1:]
                return i18n_map.get(key, val)
            return val or ""

        # 2. 递归加载 interface.json 中的 import 列表，收集所有任务定义 (tasks/*.json) 与预设序列 (tasks/preset/default.json)
        all_tasks: List[Dict[str, Any]] = list(interface_data.get("task", []))
        presets: List[Dict[str, Any]] = []
        preset_file_path = os.path.join(root_dir, "tasks", "preset", "default.json")
        raw_preset_data: Dict[str, Any] = {}

        for rel_import in interface_data.get("import", []):
            imp_path = os.path.join(root_dir, rel_import)
            if not os.path.exists(imp_path):
                continue
            try:
                with open(imp_path, "r", encoding="utf-8") as f:
                    imp_json = json.load(f)
                if "task" in imp_json and isinstance(imp_json["task"], list):
                    for t_item in imp_json["task"]:
                        all_tasks.append({
                            "name": t_item.get("name", ""),
                            "label": resolve_i18n(t_item.get("label", t_item.get("name", ""))),
                            "description": resolve_i18n(t_item.get("description", "")),
                            "entry": t_item.get("entry", ""),
                            "group": t_item.get("group", []),
                            "option": t_item.get("option", [])
                        })
                if "preset" in imp_json and isinstance(imp_json["preset"], list):
                    raw_preset_data = imp_json
                    for p_item in imp_json["preset"]:
                        presets.append({
                            "name": p_item.get("name", ""),
                            "label": resolve_i18n(p_item.get("label", p_item.get("name", ""))),
                            "description": resolve_i18n(p_item.get("description", "")),
                            "task": p_item.get("task", [])
                        })
            except Exception:
                pass

        # 如果 interface.json 没有显式 import 但存在 tasks/preset/default.json，也加载它
        if not presets and os.path.exists(preset_file_path):
            try:
                with open(preset_file_path, "r", encoding="utf-8") as f:
                    raw_preset_data = json.load(f)
                for p_item in raw_preset_data.get("preset", []):
                    presets.append({
                        "name": p_item.get("name", ""),
                        "label": resolve_i18n(p_item.get("label", p_item.get("name", ""))),
                        "description": resolve_i18n(p_item.get("description", "")),
                        "task": p_item.get("task", [])
                    })
            except Exception:
                pass

        # 3. 读取 config/mxu-MaaFgo.json (MXU 客户端实际保存的用户实例任务序列)
        proj_name = interface_data.get("name", "MaaFgo")
        mxu_config_path = os.path.join(root_dir, "config", f"mxu-{proj_name}.json")
        if not os.path.exists(mxu_config_path):
            mxu_config_path = os.path.join(root_dir, "config", "mxu-MaaFgo.json")

        mxu_data: Dict[str, Any] = {}
        mxu_instances: List[Dict[str, Any]] = []
        active_instance_id = ""
        if os.path.exists(mxu_config_path):
            try:
                with open(mxu_config_path, "r", encoding="utf-8") as f:
                    mxu_data = json.load(f)
                mxu_instances = mxu_data.get("instances", [])
                active_instance_id = mxu_data.get("lastActiveInstanceId", "")
            except Exception:
                pass

        return {
            "supported": True,
            "project_name": proj_name,
            "version": interface_data.get("version", "未知"),
            "interface_path": interface_path,
            "preset_file_path": preset_file_path,
            "mxu_config_path": mxu_config_path,
            "available_tasks": all_tasks,
            "presets": presets,
            "raw_preset_data": raw_preset_data,
            "mxu_instances": mxu_instances,
            "active_instance_id": active_instance_id,
            "mxu_web_port": mxu_data.get("settings", {}).get("webServerPort", 12701),
            "battle_editor_port": 18765
        }

    @staticmethod
    def save_maa_preset_and_mxu(
        root_dir: str,
        updated_preset_data: Optional[Dict[str, Any]] = None,
        updated_instance_tasks: Optional[List[Dict[str, Any]]] = None,
        instance_id: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        支持同时或分别保存：
        1. tasks/preset/default.json (预设任务序列文件)
        2. config/mxu-MaaFgo.json (MXU 实际运行实例的任务序列列表 instances[].tasks)
        """
        saved_files = []
        try:
            if updated_preset_data is not None:
                preset_path = os.path.join(root_dir, "tasks", "preset", "default.json")
                os.makedirs(os.path.dirname(preset_path), exist_ok=True)
                with open(preset_path, "w", encoding="utf-8") as f:
                    json.dump(updated_preset_data, f, ensure_ascii=False, indent=4)
                saved_files.append(preset_path)

            if updated_instance_tasks is not None:
                mxu_path = os.path.join(root_dir, "config", "mxu-MaaFgo.json")
                if os.path.exists(mxu_path):
                    with open(mxu_path, "r", encoding="utf-8") as f:
                        mxu_data = json.load(f)
                else:
                    mxu_data = {"version": "1.0", "instances": []}

                instances = mxu_data.get("instances", [])
                target_inst = None
                for inst in instances:
                    if instance_id and inst.get("id") == instance_id:
                        target_inst = inst
                        break
                if not target_inst and instances:
                    target_inst = instances[0]

                if target_inst is not None:
                    ctrl_name = target_inst.get("controllerName", "安卓设备")
                    existing_by_name = {t.get("taskName"): t for t in target_inst.get("tasks", [])}
                    new_tasks_list = []
                    for item in updated_instance_tasks:
                        tname = item.get("taskName") or item.get("name")
                        if not tname:
                            continue
                        is_en = bool(item.get("enabled", True))
                        if tname in existing_by_name and "optionValues" in existing_by_name[tname]:
                            base_t = dict(existing_by_name[tname])
                            base_t["enabled"] = is_en
                            base_t["enabledByController"] = {ctrl_name: is_en}
                            if "optionValues" in item and item["optionValues"]:
                                base_t["optionValues"] = item["optionValues"]
                            new_tasks_list.append(base_t)
                        else:
                            new_tasks_list.append({
                                "id": item.get("id") or str(uuid.uuid4())[:7],
                                "taskName": tname,
                                "enabled": is_en,
                                "enabledByController": {ctrl_name: is_en},
                                "optionValues": item.get("optionValues", {}),
                                "expanded": False
                            })
                    target_inst["tasks"] = new_tasks_list
                    with open(mxu_path, "w", encoding="utf-8") as f:
                        json.dump(mxu_data, f, ensure_ascii=False, indent=2)
                    saved_files.append(mxu_path)

            return {"success": True, "saved_files": saved_files}
        except Exception as e:
            return {"success": False, "error": str(e)}

    # =========================================================================
    # ZZZAuto (绝区零一条龙) 深度适配：解析与修改 config/{inst}/one_dragon/_group.yml
    # 兼容同步 config/{inst}/one_dragon_app.yml、config/one_dragon.yml、config/{inst}/notify.yml
    # =========================================================================
    @staticmethod
    def _scan_zzz_app_metadata(root_dir: str) -> Dict[str, Dict[str, Any]]:
        """
        动态扫描 ZZZAuto 源码目录 src/zzz_od/application/**/*const.py 获取最新子任务定义：
        - APP_ID: 应用标识
        - APP_NAME: 官方中文名称 (如 每日签到、录像店营业、咖啡店、体力刷本 等)
        - DEFAULT_GROUP: 是否属于一条龙主序列显示与执行的应用 (过滤掉 scratch_card/trigrams_collection 等内部子应用)
        - PRIORITY: 默认排序优先级
        """
        meta: Dict[str, Dict[str, Any]] = {
            k: dict(v) for k, v in ZZZ_ONEDRAGON_DEFAULT_META.items()
        }
        src_app_dir = os.path.join(root_dir, "src", "zzz_od", "application")
        if not os.path.exists(src_app_dir):
            return meta

        for const_path in glob.glob(os.path.join(src_app_dir, "**", "*const.py"), recursive=True):
            try:
                with open(const_path, "r", encoding="utf-8") as f:
                    tree = ast.parse(f.read(), filename=const_path)
                vals: Dict[str, Any] = {}
                for node in tree.body:
                    if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                        k = node.targets[0].id
                        if k in ("APP_ID", "APP_NAME", "DEFAULT_GROUP", "INTERNAL_APP", "PRIORITY", "NEED_NOTIFY"):
                            try:
                                vals[k] = ast.literal_eval(node.value)
                            except Exception:
                                pass
                app_id = vals.get("APP_ID")
                if app_id and isinstance(app_id, str):
                    meta[app_id] = {
                        "label": vals.get("APP_NAME", meta.get(app_id, {}).get("label", app_id)),
                        "default_group": bool(vals.get("DEFAULT_GROUP", False)),
                        "internal_app": bool(vals.get("INTERNAL_APP", False)),
                        "priority": int(vals.get("PRIORITY", 9999)),
                    }
            except Exception:
                continue
        return meta

    @staticmethod
    def _resolve_active_zzz_instance(od_main_data: Dict[str, Any], requested_instance: Optional[str] = None) -> str:
        """从 config/one_dragon.yml 的 instance_list 中解析当前激活的账号实例名（如 '01'）"""
        if requested_instance:
            return str(requested_instance).zfill(2) if str(requested_instance).isdigit() else str(requested_instance)
        inst_list = od_main_data.get("instance_list", [])
        if isinstance(inst_list, list):
            for inst in inst_list:
                if isinstance(inst, dict) and inst.get("active"):
                    idx = inst.get("idx", 1)
                    return f"{int(idx):02d}" if isinstance(idx, int) else str(inst.get("name", "01"))
            if inst_list and isinstance(inst_list[0], dict):
                idx = inst_list[0].get("idx", 1)
                return f"{int(idx):02d}" if isinstance(idx, int) else str(inst_list[0].get("name", "01"))
        return "01"

    @staticmethod
    def read_zzz_settings(root_dir: str, instance_name: Optional[str] = None) -> Dict[str, Any]:
        """
        精确读取 ZZZAuto (ZenlessZoneZero-OneDragon) 实际生效的一条龙任务配置：
        1. config/one_dragon.yml (实例列表 instance_list、运行实例模式 instance_run、结束后操作 after_done)
        2. config/{inst}/one_dragon/_group.yml (ZZZAuto 2.x 真实读取与执行的一条龙应用组配置 app_list)
           并完全复刻 ApplicationGroupConfig.update_full_app_list 的 DEFAULT_GROUP 过滤与排序逻辑
        3. config/{inst}/app_run_record/{app_id}.yml (读取每个子任务的“上次运行”时间与完成状态)
        4. config/{inst}/notify.yml (读取“应用通知”总开关 enable_notify)
        """
        if not root_dir or not os.path.exists(root_dir):
            return {"supported": False, "reason": "工具根目录未配置或不存在"}

        od_main_path = os.path.join(root_dir, "config", "one_dragon.yml")
        od_main_data: Dict[str, Any] = {}
        if os.path.exists(od_main_path):
            try:
                with open(od_main_path, "r", encoding="utf-8") as f:
                    od_main_data = yaml.safe_load(f) or {}
            except Exception:
                pass

        inst_dir_name = ToolInspector._resolve_active_zzz_instance(od_main_data, instance_name)
        app_meta = ToolInspector._scan_zzz_app_metadata(root_dir)

        # 所有 DEFAULT_GROUP = True 的标准一条龙应用（按 PRIORITY 排序作为新注册应用默认顺序）
        default_group_ids = [
            aid for aid, m in sorted(app_meta.items(), key=lambda x: x[1].get("priority", 9999))
            if m.get("default_group", False)
        ]
        default_group_set = set(default_group_ids)

        # 读取 ZZZAuto 真实生效的 config/{inst}/one_dragon/_group.yml
        group_yml_path = os.path.join(root_dir, "config", inst_dir_name, "one_dragon", "_group.yml")
        legacy_yml_path = os.path.join(root_dir, "config", inst_dir_name, "one_dragon_app.yml")

        raw_all_apps: List[Dict[str, Any]] = []
        active_config_path = group_yml_path

        if os.path.exists(group_yml_path):
            try:
                with open(group_yml_path, "r", encoding="utf-8") as f:
                    grp_data = yaml.safe_load(f) or {}
                for item in grp_data.get("app_list", []):
                    if isinstance(item, dict) and item.get("app_id"):
                        raw_all_apps.append({
                            "app_id": str(item["app_id"]),
                            "enabled": bool(item.get("enabled", False))
                        })
            except Exception:
                pass
        elif os.path.exists(legacy_yml_path):
            # 兼容尚未生成 _group.yml 的旧版目录
            active_config_path = legacy_yml_path
            try:
                with open(legacy_yml_path, "r", encoding="utf-8") as f:
                    leg_data = yaml.safe_load(f) or {}
                run_set = set(leg_data.get("app_run_list", []))
                for aid in leg_data.get("app_order", []):
                    raw_all_apps.append({
                        "app_id": str(aid),
                        "enabled": str(aid) in run_set
                    })
            except Exception:
                pass

        # 复刻 ApplicationGroupConfig.update_full_app_list:
        # 1. 新注册但尚未持久化到 _group.yml 的 DEFAULT_GROUP 应用排在前面（默认未启用）
        # 2. 已持久化在 _group.yml 且属于 DEFAULT_GROUP 的应用按 _group.yml 顺序排列
        persisted_ids = {item["app_id"] for item in raw_all_apps}
        transient_items = [
            {"app_id": aid, "enabled": False}
            for aid in default_group_ids
            if aid not in persisted_ids
        ]
        persisted_visible_items = [
            item for item in raw_all_apps
            if item["app_id"] in default_group_set
        ]
        visible_app_list = transient_items + persisted_visible_items

        # 读取每个子任务的上次运行记录 config/{inst}/app_run_record/{app_id}.yml
        record_dir = os.path.join(root_dir, "config", inst_dir_name, "app_run_record")
        structured_steps: List[Dict[str, Any]] = []
        for item in visible_app_list:
            aid = item["app_id"]
            m = app_meta.get(aid, {"label": aid})
            last_run_time = "-"
            run_status = 0
            rec_path = os.path.join(record_dir, f"{aid}.yml")
            if os.path.exists(rec_path):
                try:
                    with open(rec_path, "r", encoding="utf-8") as rf:
                        rec_data = yaml.safe_load(rf) or {}
                    last_run_time = str(rec_data.get("run_time", "-") or "-")
                    run_status = int(rec_data.get("run_status", 0) or 0)
                except Exception:
                    pass

            structured_steps.append({
                "id": aid,
                "label": m.get("label", aid),
                "enabled": bool(item.get("enabled", False)),
                "last_run_time": last_run_time,
                "run_status": run_status
            })

        # 读取应用通知开关 config/{inst}/notify.yml
        notify_yml_path = os.path.join(root_dir, "config", inst_dir_name, "notify.yml")
        enable_notify = False
        if os.path.exists(notify_yml_path):
            try:
                with open(notify_yml_path, "r", encoding="utf-8") as nf:
                    ndata = yaml.safe_load(nf) or {}
                enable_notify = bool(ndata.get("enable_notify", False))
            except Exception:
                pass

        return {
            "supported": True,
            "root_dir": root_dir,
            "instance_name": inst_dir_name,
            "od_main_path": od_main_path,
            "app_yml_path": active_config_path,
            "group_yml_path": group_yml_path,
            "od_main_data": od_main_data,
            "enable_notify": enable_notify,
            "structured_steps": structured_steps,
            "app_names_dict": {k: v["label"] for k, v in app_meta.items()}
        }

    @staticmethod
    def save_zzz_pipeline(
        root_dir: str,
        structured_steps: List[Dict[str, Any]],
        after_done: Optional[str] = None,
        instance_run: Optional[str] = None,
        enable_notify: Optional[bool] = None,
        instance_name: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        将用户在 GAB 前端勾选与排序后的绝区零一条龙任务序列写回：
        1. config/{inst}/one_dragon/_group.yml (ZZZAuto 实际读取与执行的主配置文件，严格保持内部应用原位)
        2. config/{inst}/one_dragon_app.yml (旧版配置文件同步更新，保持向后兼容)
        3. config/one_dragon.yml (更新 after_done 结束后操作与 instance_run 运行实例范围)
        4. config/{inst}/notify.yml (更新 enable_notify 应用通知总开关)
        """
        if not root_dir or not os.path.exists(root_dir):
            return {"success": False, "error": "工具根目录不存在"}

        try:
            od_main_path = os.path.join(root_dir, "config", "one_dragon.yml")
            od_main_data: Dict[str, Any] = {}
            if os.path.exists(od_main_path):
                with open(od_main_path, "r", encoding="utf-8") as f:
                    od_main_data = yaml.safe_load(f) or {}

            inst_dir_name = ToolInspector._resolve_active_zzz_instance(od_main_data, instance_name)
            group_yml_path = os.path.join(root_dir, "config", inst_dir_name, "one_dragon", "_group.yml")
            os.makedirs(os.path.dirname(group_yml_path), exist_ok=True)

            # 读取现有的 _group.yml，保留非 DEFAULT_GROUP 的内部应用（如 scratch_card、trigrams_collection）原位
            existing_all_apps: List[Dict[str, Any]] = []
            if os.path.exists(group_yml_path):
                try:
                    with open(group_yml_path, "r", encoding="utf-8") as f:
                        grp_data = yaml.safe_load(f) or {}
                    for item in grp_data.get("app_list", []):
                        if isinstance(item, dict) and item.get("app_id"):
                            existing_all_apps.append({
                                "app_id": str(item["app_id"]),
                                "enabled": bool(item.get("enabled", False))
                            })
                except Exception:
                    pass

            new_persisted = [
                {"app_id": str(s["id"]), "enabled": bool(s.get("enabled", False))}
                for s in structured_steps if s.get("id")
            ]

            if existing_all_apps:
                # 严格遵循 ApplicationGroupConfig.save_app_list() 的原位替换算法：
                # 将已存在的可见应用槽位按用户新顺序替换，内部应用（scratch_card / trigrams_collection）保持原索引槽位不变
                active_set = {item["app_id"] for item in new_persisted}
                existing_ids = {item["app_id"] for item in existing_all_apps}
                in_existing_items = [item for item in new_persisted if item["app_id"] in existing_ids]
                brand_new_items = [item for item in new_persisted if item["app_id"] not in existing_ids]

                active_indices = [
                    i for i, item in enumerate(existing_all_apps)
                    if item["app_id"] in active_set
                ]
                for idx_slot, new_item in zip(active_indices, in_existing_items):
                    existing_all_apps[idx_slot] = new_item
                final_app_list = existing_all_apps + brand_new_items
            else:
                final_app_list = new_persisted

            with open(group_yml_path, "w", encoding="utf-8") as f:
                yaml.safe_dump({"app_list": final_app_list}, f, allow_unicode=True, sort_keys=False)

            # 同步写入旧版 one_dragon_app.yml 以确保完整兼容
            app_yml_path = os.path.join(root_dir, "config", inst_dir_name, "one_dragon_app.yml")
            app_order = [item["app_id"] for item in new_persisted]
            app_run_list = [item["app_id"] for item in new_persisted if item["enabled"]]
            with open(app_yml_path, "w", encoding="utf-8") as f:
                yaml.safe_dump({"app_order": app_order, "app_run_list": app_run_list}, f, allow_unicode=True, sort_keys=False)

            # 更新 config/one_dragon.yml (after_done / instance_run)
            od_changed = False
            if after_done is not None:
                od_main_data["after_done"] = after_done
                od_changed = True
            if instance_run is not None:
                od_main_data["instance_run"] = instance_run
                od_changed = True
            if od_changed:
                with open(od_main_path, "w", encoding="utf-8") as f:
                    yaml.safe_dump(od_main_data, f, allow_unicode=True, sort_keys=False)

            # 更新 config/{inst}/notify.yml (enable_notify)
            if enable_notify is not None:
                notify_yml_path = os.path.join(root_dir, "config", inst_dir_name, "notify.yml")
                notify_data: Dict[str, Any] = {}
                if os.path.exists(notify_yml_path):
                    try:
                        with open(notify_yml_path, "r", encoding="utf-8") as nf:
                            notify_data = yaml.safe_load(nf) or {}
                    except Exception:
                        pass
                notify_data["enable_notify"] = bool(enable_notify)
                with open(notify_yml_path, "w", encoding="utf-8") as nf:
                    yaml.safe_dump(notify_data, nf, allow_unicode=True, sort_keys=False)

            return {"success": True, "path": group_yml_path}
        except Exception as e:
            return {"success": False, "error": str(e)}

    @staticmethod
    def read_zzz_charge_plan(root_dir: str, instance_name: Optional[str] = None) -> Dict[str, Any]:
        """读取指定账号实例的体力刷本计划 (config/{inst}/charge_plan.yml)"""
        if not root_dir or not os.path.exists(root_dir):
            return {"success": False, "error": "工具根目录不存在"}
        try:
            od_main_path = os.path.join(root_dir, "config", "one_dragon.yml")
            od_main_data: Dict[str, Any] = {}
            if os.path.exists(od_main_path):
                with open(od_main_path, "r", encoding="utf-8") as f:
                    od_main_data = yaml.safe_load(f) or {}
            inst_dir_name = ToolInspector._resolve_active_zzz_instance(od_main_data, instance_name)
            plan_path = os.path.join(root_dir, "config", inst_dir_name, "charge_plan.yml")
            if not os.path.exists(plan_path):
                return {"success": False, "error": f"找不到体力计划文件: {plan_path}"}
            with open(plan_path, "r", encoding="utf-8") as f:
                data = yaml.safe_load(f) or {}
            return {
                "success": True,
                "instance_name": inst_dir_name,
                "plan_path": plan_path,
                "data": data
            }
        except Exception as e:
            return {"success": False, "error": str(e)}

    @staticmethod
    def save_zzz_charge_plan(root_dir: str, plan_data: Dict[str, Any], instance_name: Optional[str] = None) -> Dict[str, Any]:
        """保存指定账号实例的体力刷本计划 (config/{inst}/charge_plan.yml)"""
        if not root_dir or not os.path.exists(root_dir):
            return {"success": False, "error": "工具根目录不存在"}
        try:
            od_main_path = os.path.join(root_dir, "config", "one_dragon.yml")
            od_main_data: Dict[str, Any] = {}
            if os.path.exists(od_main_path):
                with open(od_main_path, "r", encoding="utf-8") as f:
                    od_main_data = yaml.safe_load(f) or {}
            inst_dir_name = ToolInspector._resolve_active_zzz_instance(od_main_data, instance_name)
            plan_path = os.path.join(root_dir, "config", inst_dir_name, "charge_plan.yml")
            os.makedirs(os.path.dirname(plan_path), exist_ok=True)
            with open(plan_path, "w", encoding="utf-8") as f:
                yaml.safe_dump(plan_data, f, allow_unicode=True, sort_keys=False)
            return {"success": True, "message": "体力刷本计划已保存", "path": plan_path}
        except Exception as e:
            return {"success": False, "error": str(e)}

    @staticmethod
    def parse_cli_help(help_text: str) -> List[Dict[str, Any]]:
        """通用命令行 --help 文本解析器，支持 argparse、MXU/CLI11、GNU 格式"""
        results: List[Dict[str, Any]] = []
        if not help_text:
            return results

        lines = help_text.strip().splitlines()
        i = 0
        while i < len(lines):
            line = lines[i]
            # 匹配包含参数声明的行，如 -h, --help 或 --autostart 或 -i, --instance <实例名>
            m = re.match(
                r'^\s*(-[a-zA-Z0-9](?:\s+<[^>]+>|\s+\[[^\]]+\]|\s+[A-Za-z0-9_]+)?)?(?:,\s*)?(--[a-zA-Z0-9_\-]+(?:\s+<[^>]+>|\s+\[[^\]]+\]|\s+[A-Za-z0-9_]+)?)?(.*)$',
                line
            )
            if m and (m.group(1) or m.group(2)):
                short_part = (m.group(1) or '').strip()
                long_part = (m.group(2) or '').strip()
                rest = (m.group(3) or '').strip()
                desc = rest

                # 若同一行无说明，向后寻找缩进说明行 (如 MXU / CLI11 风格)
                if not desc:
                    desc_lines = []
                    while i + 1 < len(lines):
                        next_l = lines[i + 1]
                        if not next_l.strip():
                            if desc_lines:
                                break
                            i += 1
                            continue
                        if re.match(r'^\s*-[a-zA-Z0-9-]', next_l):
                            break
                        desc_lines.append(next_l.strip())
                        i += 1
                    desc = ' '.join(desc_lines)
                else:
                    # 同一行已有说明，检查是否后续行也是折行说明
                    while i + 1 < len(lines):
                        next_l = lines[i + 1]
                        if next_l.strip() and not re.match(r'^\s*-[a-zA-Z0-9-]', next_l) and len(next_l) - len(next_l.lstrip()) >= 6:
                            desc += ' ' + next_l.strip()
                            i += 1
                        else:
                            break

                s_flag = short_part.split()[0] if short_part else ''
                l_flag = long_part.split()[0] if long_part else ''
                flag_to_use = s_flag or l_flag
                display_title = (short_part + (', ' if short_part and long_part else '') + long_part).strip()

                if flag_to_use:
                    results.append({
                        "short": s_flag,
                        "long": l_flag,
                        "flag": flag_to_use,
                        "display": display_title,
                        "desc": desc or "官方命令行参数",
                        "recommended": flag_to_use in ("-o", "--onedragon", "-c", "--close-game", "--autostart", "-q", "--quit-after-run", "-d", "--daily")
                    })
            i += 1
        return results

    @staticmethod
    def inspect_cli_options(exec_path: str = "", tool_type: str = "", root_dir: str = "") -> Dict[str, Any]:
        """
        探测指定工具可执行文件的命令行支持参数与预设对照表
        1. 针对已知工具 (MaaFgo, ZZZAuto, MaaPiCli) 提供精准官方参数知识表与推荐预设组合
        2. 若给定真实程序路径，安全执行 --help 捕获实时原生参数与说明
        """
        exec_path = (exec_path or "").strip().strip('"').strip("'")
        root_dir = (root_dir or "").strip().strip('"').strip("'")
        if not exec_path and root_dir and os.path.exists(root_dir):
            # 自动探测候选可执行程序
            for cand in ["OneDragon-Launcher.exe", "MaaFgo.exe", "MaaPiCli.exe", "mxu.exe"]:
                p = os.path.join(root_dir, cand)
                if os.path.exists(p):
                    exec_path = p
                    break

        exe_name = os.path.basename(exec_path).lower() if exec_path else ""
        t_type = (tool_type or "").lower()

        is_zzz = "onedragon" in exe_name or "zzz" in exe_name or t_type == "zzzauto" or "zenless" in (root_dir or "").lower()
        is_maafgo = "maafgo" in exe_name or "mxu" in exe_name or t_type == "maafgo" or "fgo" in (root_dir or "").lower()
        is_maapicli = "maapicli" in exe_name

        presets: List[Dict[str, Any]] = []
        known_options: List[Dict[str, Any]] = []
        raw_help = ""

        # 1. 尝试动态运行 --help
        if exec_path and os.path.exists(exec_path) and os.path.isfile(exec_path):
            try:
                res = subprocess.run([exec_path, "--help"], capture_output=True, timeout=3)
                raw_bytes = res.stdout or res.stderr or b""
                try:
                    raw_help = raw_bytes.decode("utf-8")
                except Exception:
                    raw_help = raw_bytes.decode("gbk", errors="replace")
            except Exception as e:
                raw_help = f"无法调用 --help 获取帮助: {e}"

        dynamic_options = ToolInspector.parse_cli_help(raw_help) if raw_help else []

        # 2. 内置知识库强化 (针对二游自动化提供高可用对照与预设)
        if is_zzz:
            presets = [
                {
                    "name": "推荐一条龙 (完成后退出游戏)",
                    "args": "-o -c",
                    "desc": "启动一条龙全部日常，任务完成后自动关闭游戏客户端，适合日常串联执行"
                },
                {
                    "name": "仅执行一条龙 (保持游戏开启)",
                    "args": "-o",
                    "desc": "启动一条龙全部日常，任务完成后保留游戏在当前画面"
                },
                {
                    "name": "一条龙并关机",
                    "args": "-o -c -s",
                    "desc": "全部日常完成后自动关闭游戏并在 60 秒后关闭计算机"
                }
            ]
            known_options = [
                {"flag": "-o", "display": "-o, --onedragon", "desc": "启动绝区零一条龙自动化日常任务流水线", "recommended": True},
                {"flag": "-c", "display": "-c, --close-game", "desc": "一条龙执行完成后自动退出游戏客户端释放资源", "recommended": True},
                {"flag": "-i", "display": "-i INSTANCE, --instance", "desc": "指定运行的账号实例序号 (如: -i 1，默认不传为全部)", "recommended": False},
                {"flag": "-s", "display": "-s [SHUTDOWN], --shutdown", "desc": "任务完成后自动关闭电脑 (可指定延迟秒数，默认60秒)", "recommended": False},
                {"flag": "--hibernate", "display": "--hibernate", "desc": "任务完成后电脑进入休眠状态", "recommended": False},
                {"flag": "--sleep", "display": "--sleep", "desc": "任务完成后电脑进入睡眠状态", "recommended": False},
                {"flag": "-v", "display": "-v, --version", "desc": "查看启动器与代码当前版本号", "recommended": False}
            ]
        elif is_maafgo:
            # 读取当前实例名
            active_inst = "默认设置"
            if root_dir and os.path.exists(root_dir):
                cfg_p = os.path.join(root_dir, "config", "mxu-MaaFgo.json")
                if os.path.exists(cfg_p):
                    try:
                        with open(cfg_p, "r", encoding="utf-8") as f:
                            d = json.load(f)
                            insts = d.get("instances", [])
                            if insts:
                                active_inst = insts[0].get("name", "默认设置")
                    except Exception:
                        pass

            presets = [
                {
                    "name": "推荐日常自动化 (完成后自动退出)",
                    "args": f'--autostart -i "{active_inst}" --quit-after-run',
                    "desc": "开机自动化模式运行，并在跑完 FGO 日常后自动退出释放控制权，日常序列核心配置"
                },
                {
                    "name": "仅触发自动化 (不退出窗口)",
                    "args": f'--autostart -i "{active_inst}"',
                    "desc": "触发 FGO 任务流，完成后停留在 MaaFgo 界面不退出"
                }
            ]
            known_options = [
                {"flag": "--autostart", "display": "--autostart", "desc": "以自动化开机模式运行，并立即触发自动执行逻辑", "recommended": True},
                {"flag": "-i", "display": '-i, --instance <实例名>', "desc": f'指定要运行的配置实例名 (如: -i "{active_inst}")', "recommended": True},
                {"flag": "-q", "display": "-q, --quit-after-run", "desc": "本次自动任务完成后自动退出程序 (用于让出控制权给下一个脚本)", "recommended": True},
                {"flag": "-h", "display": "-h, --help", "desc": "显示帮助信息并退出", "recommended": False}
            ]
        elif is_maapicli:
            presets = [
                {
                    "name": "执行默认日常任务",
                    "args": "-d",
                    "desc": "调用 MaaPiCli 执行默认日程任务"
                }
            ]
            known_options = [
                {"flag": "-d", "display": "-d, --daily", "desc": "直接执行每日日常任务", "recommended": True},
                {"flag": "-c", "display": "-c, --config <FILE>", "desc": "指定自定义配置文件路径", "recommended": False}
            ]

        # 3. 合并选项列表 (以原生探测到的优先，无冲突补充)
        merged_options = []
        seen_flags = set()

        for opt in (known_options or dynamic_options):
            f = opt.get("flag") or opt.get("short") or opt.get("long")
            if f and f not in seen_flags:
                seen_flags.add(f)
                merged_options.append(opt)

        for opt in dynamic_options:
            f = opt.get("flag") or opt.get("short") or opt.get("long")
            if f and f not in seen_flags:
                seen_flags.add(f)
                merged_options.append(opt)

        return {
            "success": True,
            "exec_path": exec_path,
            "detected_tool": "ZZZAuto" if is_zzz else ("MaaFgo" if is_maafgo else (exe_name or "未知工具")),
            "presets": presets,
            "options": merged_options,
            "raw_help": raw_help
        }
