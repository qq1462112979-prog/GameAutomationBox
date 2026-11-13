# -*- coding: utf-8 -*-
"""
第三方脚本工具自动更新服务 (Auto-Update Service)
支持三种更新机制，完美兼容 MaaFgo、ZZZAuto (绝区零一条龙) 与通用 MAA 二游项目：
1. GitHub Releases API 检测最新版本 (如 xlxyvergil/MaaFgo)
2. Git 仓库状态检测与一键 git pull 更新 (如 OneDragon-Anything/ZenlessZoneZero-OneDragon 源码/启动器环境)
3. 直接调用第三方工具自带的内部更新程序/接口 (builtin_updater_cmd)
"""

import os
import json
import subprocess
from datetime import datetime
from typing import Dict, Any
import requests

from gab.core.models import ToolConfig, UpdateMethod
from gab.core.config import config_manager
from gab.services.runner import runner_service, decode_console_bytes


class UpdaterService:
    """第三方自动化工具版本检测与自动更新服务"""

    @staticmethod
    def check_tool_update(tool: ToolConfig) -> Dict[str, Any]:
        """检测指定工具的本地版本与远端最新版本"""
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        tool.update.last_check_time = now_str

        # 1. 尝试刷新本地版本号
        if tool.root_dir and os.path.exists(tool.root_dir):
            if tool.tool_type.value == "zzzauto":
                try:
                    from gab.adapters.tool_inspector import ToolInspector
                    ver_info = ToolInspector.detect_zzz_version(tool.root_dir, tool.gui_exec_path)
                    tool.update.current_version = ver_info["launcher_version"]
                except Exception:
                    pass
            else:
                interface_file = os.path.join(tool.root_dir, "interface.json")
                git_dir = os.path.join(tool.root_dir, ".git")
                if os.path.exists(interface_file):
                    try:
                        with open(interface_file, "r", encoding="utf-8") as f:
                            data = json.load(f)
                            if data.get("version"):
                                tool.update.current_version = str(data["version"])
                    except Exception:
                        pass
                elif os.path.exists(git_dir):
                    try:
                        out = subprocess.check_output(
                            ["git", "rev-parse", "--short", "HEAD"],
                            cwd=tool.root_dir,
                            stderr=subprocess.STDOUT,
                            timeout=5
                        )
                        commit_hash = decode_console_bytes(out).strip()
                        if commit_hash:
                            tool.update.current_version = f"git@{commit_hash}"
                    except Exception:
                        pass

        # 2. 尝试通过 GitHub API 查询远端最新 Release 或 Commit
        repo = (tool.update.github_repo or "").strip().strip("/")
        release_info: Dict[str, Any] = {
            "has_update": False,
            "current_version": tool.update.current_version,
            "latest_version": tool.update.latest_version,
            "release_url": f"https://github.com/{repo}/releases" if repo else "",
            "release_notes": "",
            "download_assets": []
        }

        if repo:
            headers = {"Accept": "application/vnd.github.v3+json", "User-Agent": "GameAutomationBox/1.0"}
            api_url = f"https://api.github.com/repos/{repo}/releases/latest"
            try:
                resp = requests.get(api_url, headers=headers, timeout=8)
                if resp.status_code == 200:
                    data = resp.json()
                    tag_name = data.get("tag_name") or data.get("name") or "未知"
                    tool.update.latest_version = tag_name
                    release_info["latest_version"] = tag_name
                    release_info["release_url"] = data.get("html_url", release_info["release_url"])
                    release_info["release_notes"] = (data.get("body") or "")[:600]
                    for asset in data.get("assets", []):
                        release_info["download_assets"].append({
                            "name": asset.get("name"),
                            "url": asset.get("browser_download_url"),
                            "size_mb": round((asset.get("size") or 0) / (1024 * 1024), 2)
                        })
                    if tool.update.current_version not in ("未知", "待导入目录检测") and tag_name != tool.update.current_version:
                        release_info["has_update"] = True
                else:
                    # 如果该项目没有发 Release 而是直接通过分支维护，则查询最新 commit
                    commits_url = f"https://api.github.com/repos/{repo}/commits?per_page=1"
                    c_resp = requests.get(commits_url, headers=headers, timeout=8)
                    if c_resp.status_code == 200 and isinstance(c_resp.json(), list) and c_resp.json():
                        latest_c = c_resp.json()[0]
                        sha = (latest_c.get("sha") or "")[:7]
                        msg = latest_c.get("commit", {}).get("message", "").splitlines()[0]
                        tool.update.latest_version = f"git@{sha}"
                        release_info["latest_version"] = f"git@{sha} ({msg[:30]})"
                        if tool.update.current_version != f"git@{sha}":
                            release_info["has_update"] = True
            except Exception as e:
                release_info["error"] = f"连接 GitHub 检测更新超时或受限: {e}"

        config_manager.upsert_tool(tool)
        return {
            "success": True,
            "tool_id": tool.id,
            "tool_name": tool.name,
            **release_info
        }

    @staticmethod
    def execute_tool_update(tool: ToolConfig) -> Dict[str, Any]:
        """
        执行第三方工具的更新动作：
        - 若配置了 builtin_updater_cmd，直接拉起第三方工具内置更新器
        - 若目录下存在 .git 或更新方式为 GIT_PULL，自动执行 git pull
        - 若为普通压缩包发行版，返回最新 Release 下载引导与内置更新调用结果
        """
        runner_service.emit_system_log(f"正在为 [{tool.name}] 执行更新操作 (模式: {tool.update.method.value})...", tool.id)

        # 1. 优先检查是否有内置更新脚本/程序
        if tool.update.builtin_updater_cmd:
            cmd = tool.update.builtin_updater_cmd
            cwd = tool.root_dir if (tool.root_dir and os.path.exists(tool.root_dir)) else None
            try:
                proc = subprocess.Popen(cmd, cwd=cwd, shell=True)
                runner_service.emit_system_log(f"已启动 [{tool.name}] 内置更新程序 (PID={proc.pid}): {cmd}", tool.id)
                return {"success": True, "message": f"已调用第三方内置更新程序: {cmd}"}
            except Exception as e:
                return {"success": False, "error": f"调用内置更新程序失败: {e}"}

        # 2. 检查是否可以通过 Git Pull 直接更新
        if tool.root_dir and os.path.exists(os.path.join(tool.root_dir, ".git")):
            try:
                out = subprocess.check_output(
                    ["git", "pull"],
                    cwd=tool.root_dir,
                    stderr=subprocess.STDOUT,
                    timeout=30
                )
                output_text = decode_console_bytes(out).strip()
                runner_service.emit_system_log(f"[{tool.name}] Git 更新输出:\n{output_text}", tool.id)
                UpdaterService.check_tool_update(tool)
                return {"success": True, "message": "Git Pull 更新完成", "output": output_text}
            except Exception as e:
                return {"success": False, "error": f"Git Pull 执行失败: {e}"}

        # 3. 针对 OneDragon-Launcher，其启动器自身支持更新检查
        if tool.gui_exec_path and "onedragon-launcher.exe" in tool.gui_exec_path.lower() and os.path.exists(tool.gui_exec_path):
            try:
                proc = subprocess.Popen(f'"{tool.gui_exec_path}"', cwd=tool.root_dir, shell=True)
                runner_service.emit_system_log(f"已拉起 OneDragon-Launcher 进行内置版本同步 (PID={proc.pid})", tool.id)
                return {"success": True, "message": "已拉起 OneDragon-Launcher 执行内置更新"}
            except Exception as e:
                return {"success": False, "error": str(e)}

        # 4. 其它情况先执行远端版本检查并返回 Release 下载信息
        check_res = UpdaterService.check_tool_update(tool)
        return {
            "success": True,
            "message": "已完成远端版本检测，请查看最新 Release 信息或配置内置更新程序路径",
            "check_result": check_res
        }


updater_service = UpdaterService()

