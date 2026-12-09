# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - Git 源码运行模式自更新助手
负责：
1. 判定当前目录是否为可用的 Git 源码部署环境（存在 .git 与 run_gab.py 且系统安装 git）
2. 执行 git fetch / rev-list / diff 检测远端新提交、变更摘要与依赖/桌面壳变动信号
3. 在工作区干净的前提下执行 git pull --ff-only 无损快进更新
"""

import hashlib
import os
import shutil
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from gab.core.io_utils import read_app_package_version
from gab.core.win_utils import NO_WINDOW_FLAGS


def is_git_source_repo(base_dir: Path) -> bool:
    """判断目录是否为可检测/拉取更新的 Git 源码仓库。"""
    if not (base_dir / ".git").exists() or not (base_dir / "run_gab.py").is_file():
        return False
    return bool(shutil.which("git"))


def build_git_env(net_cfg: Optional[Dict[str, Any]] = None) -> Dict[str, str]:
    """构建不触发交互弹窗且透传系统/GAB 代理配置的 Git 子进程环境变量。"""
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    proxies = (net_cfg or {}).get("proxies") or {}
    http_proxy = str(proxies.get("http") or "").strip()
    https_proxy = str(proxies.get("https") or http_proxy).strip()
    if http_proxy:
        env.setdefault("HTTP_PROXY", http_proxy)
        env.setdefault("http_proxy", http_proxy)
    if https_proxy:
        env.setdefault("HTTPS_PROXY", https_proxy)
        env.setdefault("https_proxy", https_proxy)
    return env


def run_git_command(
    base_dir: Path,
    args: List[str],
    net_cfg: Optional[Dict[str, Any]] = None,
    timeout: int = 20,
) -> Tuple[int, str, str]:
    """静默执行 Git 命令并返回 (returncode, stdout, stderr)。"""
    git_exe = shutil.which("git")
    if not git_exe:
        return 127, "", "系统未安装 git 命令"

    res = subprocess.run(
        [git_exe, *args],
        cwd=str(base_dir),
        env=build_git_env(net_cfg),
        creationflags=NO_WINDOW_FLAGS if os.name == "nt" else 0,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )
    return res.returncode, (res.stdout or "").strip(), (res.stderr or "").strip()


def is_git_working_tree_dirty(base_dir: Path) -> bool:
    """检查 Git 工作区是否存在未提交改动（忽略未跟踪的运行时文件，.gitignore 已排除 data/tools）。"""
    code, out, _ = run_git_command(base_dir, ["status", "--porcelain"], timeout=10)
    if code != 0:
        return True
    return bool(out.strip())


def _resolve_branch_and_upstream(base_dir: Path) -> Tuple[str, str, str]:
    """解析当前分支、远端名称与上游跟踪引用；返回 (branch, remote, upstream_ref)。"""
    code, branch_out, err = run_git_command(base_dir, ["rev-parse", "--abbrev-ref", "HEAD"], timeout=10)
    if code != 0 or not branch_out:
        raise RuntimeError(f"无法读取当前 Git 分支: {err or '未知错误'}")
    branch = branch_out.strip()
    if branch == "HEAD":
        raise RuntimeError("当前处于游离 HEAD 状态，无法自动拉取分支更新，请先切换回主分支（如 git checkout main）。")

    code_up, up_out, _ = run_git_command(
        base_dir,
        ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
        timeout=10,
    )
    if code_up == 0 and "/" in up_out:
        remote, _ = up_out.split("/", 1)
        return branch, remote, up_out

    fallback_ref = f"origin/{branch}"
    code_fb, _, _ = run_git_command(base_dir, ["rev-parse", "--verify", fallback_ref], timeout=10)
    if code_fb == 0:
        return branch, "origin", fallback_ref

    raise RuntimeError(f"分支 {branch} 未关联远端跟踪分支，请先配置 upstream（如 git branch --set-upstream-to=origin/{branch}）。")


def _build_commits_page_url(base_dir: Path, remote: str, branch: str, fallback_repo: str) -> str:
    code, url_out, _ = run_git_command(base_dir, ["remote", "get-url", remote], timeout=10)
    if code == 0 and url_out:
        clean = url_out.strip()
        if clean.startswith("git@github.com:"):
            clean = "https://github.com/" + clean[len("git@github.com:"):]
        if clean.endswith(".git"):
            clean = clean[:-4]
        if clean.startswith(("http://", "https://")):
            return f"{clean}/commits/{branch}"
    return f"https://github.com/{fallback_repo}/commits/{branch}"


def _file_sha256(path: Path) -> str:
    if not path.is_file():
        return ""
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _detect_changed_scopes(base_dir: Path, base_ref: str, target_ref: str) -> Tuple[bool, bool]:
    code, diff_out, _ = run_git_command(base_dir, ["diff", "--name-only", f"{base_ref}..{target_ref}"], timeout=10)
    if code != 0 or not diff_out:
        return False, False
    files = [line.strip().replace("\\", "/") for line in diff_out.splitlines() if line.strip()]
    req_changed = any(f == "requirements.txt" for f in files)
    desktop_changed = any(f.startswith(("src-tauri/", "src-launcher/")) for f in files)
    return req_changed, desktop_changed


def check_git_source_update(
    base_dir: Path,
    current_ver: str,
    net_cfg: Dict[str, Any],
    fallback_repo: str,
) -> Dict[str, Any]:
    """拉取远端最新引用并比对当前源码仓库的提交差距。"""
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    result: Dict[str, Any] = {
        "success": False,
        "current_version": current_ver,
        "latest_version": "",
        "has_update": False,
        "is_portable": False,
        "is_git_source": True,
        "install_mode": "git_source",
        "can_self_update": True,
        "release_url": f"https://github.com/{fallback_repo}/commits/main",
        "release_notes": "",
        "published_at": "",
        "recommended_asset": None,
        "git_info": {},
        "last_check_time": now_str,
        "error": "",
    }

    try:
        branch, remote, upstream = _resolve_branch_and_upstream(base_dir)
        result["release_url"] = _build_commits_page_url(base_dir, remote, branch, fallback_repo)

        fetch_code, _, fetch_err = run_git_command(base_dir, ["fetch", remote, branch], net_cfg=net_cfg, timeout=25)
        if fetch_code != 0:
            raise RuntimeError(f"git fetch 失败: {fetch_err or '无法连接远端仓库'}")

        _, local_short, _ = run_git_command(base_dir, ["rev-parse", "--short", "HEAD"], timeout=10)
        _, remote_short, _ = run_git_command(base_dir, ["rev-parse", "--short", upstream], timeout=10)
        _, behind_str, _ = run_git_command(base_dir, ["rev-list", "--count", f"HEAD..{upstream}"], timeout=10)
        _, ahead_str, _ = run_git_command(base_dir, ["rev-list", "--count", f"{upstream}..HEAD"], timeout=10)
        _, remote_date, _ = run_git_command(base_dir, ["show", "-s", "--format=%ci", upstream], timeout=10)

        behind = int(behind_str) if behind_str.isdigit() else 0
        ahead = int(ahead_str) if ahead_str.isdigit() else 0
        dirty = is_git_working_tree_dirty(base_dir)
        req_changed, desktop_changed = _detect_changed_scopes(base_dir, "HEAD", upstream) if behind > 0 else (False, False)

        notes_lines: List[str] = []
        if behind > 0:
            _, log_out, _ = run_git_command(base_dir, ["log", "--oneline", "-n", "20", f"HEAD..{upstream}"], timeout=10)
            if log_out:
                notes_lines.append(log_out)
            if behind > 20:
                notes_lines.append(f"... 共领先 {behind} 个新提交")
            if req_changed:
                notes_lines.append("\n[提示] 包含 requirements.txt 变更，重启时将自动同步 Python 依赖。")
            if desktop_changed:
                notes_lines.append("\n[提示] 包含桌面壳/启动器源码变更，更新后可按需运行 py scripts/build_desktop.py。")
        if ahead > 0:
            notes_lines.append(f"\n[提示] 当前本地领先远端 {ahead} 个未推送提交。")

        result["success"] = True
        result["has_update"] = behind > 0
        result["latest_version"] = f"{branch}@{remote_short} (+{behind})" if behind > 0 else f"{branch}@{local_short}"
        result["published_at"] = remote_date
        result["release_notes"] = "\n".join(notes_lines).strip()
        result["git_info"] = {
            "branch": branch,
            "remote": remote,
            "upstream": upstream,
            "local_commit": local_short,
            "remote_commit": remote_short,
            "behind": behind,
            "ahead": ahead,
            "dirty": dirty,
            "requirements_changed": req_changed,
            "desktop_changed": desktop_changed,
        }
        return result
    except Exception as exc:
        result["error"] = str(exc)
        return result


def apply_git_source_pull(base_dir: Path, net_cfg: Dict[str, Any]) -> Dict[str, Any]:
    """校验工作区干净后执行 git pull --ff-only，并返回更新前后差异摘要。"""
    if is_git_working_tree_dirty(base_dir):
        raise RuntimeError("当前 Git 工作区存在未提交改动，已中止更新以免覆盖本地修改。")

    branch, remote, upstream = _resolve_branch_and_upstream(base_dir)
    code_old, old_head, _ = run_git_command(base_dir, ["rev-parse", "HEAD"], timeout=10)
    if code_old != 0 or not old_head:
        raise RuntimeError("无法获取当前 HEAD 提交记录。")

    req_hash_before = _file_sha256(base_dir / "requirements.txt")

    pull_code, pull_out, pull_err = run_git_command(
        base_dir,
        ["pull", "--ff-only", remote, branch],
        net_cfg=net_cfg,
        timeout=40,
    )
    if pull_code != 0:
        raise RuntimeError(f"git pull --ff-only 失败: {pull_err or pull_out or '存在分叉提交，请先手动处理'}")

    _, new_head, _ = run_git_command(base_dir, ["rev-parse", "HEAD"], timeout=10)
    _, new_short, _ = run_git_command(base_dir, ["rev-parse", "--short", "HEAD"], timeout=10)
    req_hash_after = _file_sha256(base_dir / "requirements.txt")
    req_changed = req_hash_before != req_hash_after
    _, desktop_changed = _detect_changed_scopes(base_dir, old_head, new_head or upstream)

    return {
        "branch": branch,
        "old_commit": old_head[:7],
        "new_commit": new_short or (new_head[:7] if new_head else ""),
        "new_version": read_app_package_version(base_dir, fallback="0.0.0"),
        "requirements_changed": req_changed,
        "desktop_changed": desktop_changed,
    }
