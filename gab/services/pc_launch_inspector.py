# -*- coding: utf-8 -*-
"""
PC 游戏自启动参数自查与 CLI 构建服务 (PC Launch Inspector & CLI Builder)
负责：
1. 静态扫描安装目录特征与 .lnk 快捷方式，零运行识别游戏引擎 (Unity / Unreal) 与启动器风险
2. 从运行中的游戏进程抓取真实命令行并分类脱敏，剔除一次性鉴权凭据
3. 根据 WindowControlConfig 与引擎指纹生成高适配的启动 CLI 参数列表
"""

import os
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from gab.core.models import WindowControlConfig
from gab.core.win_utils import resolve_shortcut_target, split_safe_command
from gab.services.process_anchors import is_safe_anchor_dir, norm_posix_path

psutil: Any = None
try:
    import psutil as _psutil
    psutil = _psutil
except ImportError:
    pass


_SENSITIVE_PARAM_KEYS = (
    "token",
    "ticket",
    "auth",
    "session",
    "cookie",
    "secret",
    "password",
    "passwd",
    "credential",
    "access_key",
    "login_code",
    "sig",
    "sign",
)

_SAFE_WINDOW_RENDER_FLAGS = {
    "-popupwindow",
    "-windowed",
    "-borderless",
    "-fullscreen",
    "-screen-fullscreen",
    "-screen-width",
    "-screen-height",
    "-screen-quality",
    "-monitor",
    "-force-d3d11",
    "-force-d3d12",
    "-dx11",
    "-dx12",
    "-vulkan",
    "-nolog",
    "-novid",
    "-skipintro",
}

_SAFE_KEY_PREFIXES = (
    "-resx=",
    "-resy=",
    "-winx=",
    "-winy=",
    "-screen-",
    "-culture=",
    "-language=",
)

_LAUNCHER_NAME_HINTS = ("launcher", "updater", "bootstrap", "patcher", "hoyoverse", "hyp")

_UNITY_SAFE_SUGGESTIONS = [
    {"label": "无边框窗口", "args": "-popupwindow -screen-fullscreen 0"},
    {"label": "1280×720 窗口", "args": "-popupwindow -screen-fullscreen 0 -screen-width 1280 -screen-height 720"},
    {"label": "1920×1080 无边框", "args": "-popupwindow -screen-fullscreen 0 -screen-width 1920 -screen-height 1080"},
]

_UNREAL_SAFE_SUGGESTIONS = [
    {"label": "无边框窗口", "args": "-borderless"},
    {"label": "1280×720 窗口", "args": "-windowed -ResX=1280 -ResY=720"},
    {"label": "1920×1080 无边框", "args": "-borderless -ResX=1920 -ResY=1080"},
]


def should_apply_window_control(win_cfg: Optional[WindowControlConfig], is_automation: bool) -> bool:
    """判断当前启动上下文是否应应用窗口与 CLI 控制预设"""
    if win_cfg is None:
        return False
    scope = (win_cfg.apply_scope or "automation_only").strip().lower()
    if scope == "off":
        return False
    if scope == "always":
        return True
    return is_automation


def resolve_pc_launch_target(exec_path: str) -> Dict[str, str]:
    """解析 PC 入口路径（支持 .lnk 快捷方式解包），返回标准化目标 exe、原有参数与工作目录"""
    raw = (exec_path or "").strip().strip('"').strip("'")
    if not raw:
        return {"raw_path": "", "target_exe": "", "shortcut_args": "", "working_dir": "", "is_shortcut": ""}

    ext = Path(raw).suffix.lower()
    if ext == ".lnk" and os.path.isfile(raw):
        sc_target, sc_args, sc_dir = resolve_shortcut_target(raw)
        target = sc_target or raw
        work_dir = sc_dir or (os.path.dirname(target) if target else "")
        return {
            "raw_path": raw,
            "target_exe": target,
            "shortcut_args": sc_args,
            "working_dir": work_dir,
            "is_shortcut": "1",
        }

    return {
        "raw_path": raw,
        "target_exe": raw,
        "shortcut_args": "",
        "working_dir": os.path.dirname(raw) if raw else "",
        "is_shortcut": "",
    }


def _scan_dir_entries(dir_path: Path) -> Tuple[List[str], List[str]]:
    """安全列举指定目录的一级文件名与子目录名（小写）"""
    files: List[str] = []
    dirs: List[str] = []
    try:
        if not dir_path.is_dir():
            return files, dirs
        for entry in dir_path.iterdir():
            low = entry.name.lower()
            if entry.is_file():
                files.append(low)
            elif entry.is_dir():
                dirs.append(low)
    except Exception:
        pass
    return files, dirs


def detect_pc_engine_fingerprint(exec_path: str) -> Dict[str, Any]:
    """零运行静态扫描 PC 游戏目录指纹，识别引擎类型、快捷方式参数与启动器风险"""
    resolved = resolve_pc_launch_target(exec_path)
    target_exe = resolved["target_exe"]
    target_path = Path(target_exe) if target_exe else None
    base_dir = target_path.parent if target_path else None
    exe_name_low = target_path.name.lower() if target_path else ""

    engine = "unknown"
    evidence: List[str] = []
    has_launcher_risk = False
    warnings: List[str] = []

    if base_dir and base_dir.is_dir():
        files, dirs = _scan_dir_entries(base_dir)
        # Unity 典型特征：同级目录存在 UnityPlayer.dll 或 *_Data 子目录
        unity_data_dirs = [d for d in dirs if d.endswith("_data")]
        if "unityplayer.dll" in files or unity_data_dirs:
            engine = "unity"
            if "unityplayer.dll" in files:
                evidence.append("UnityPlayer.dll")
            if unity_data_dirs:
                evidence.append(f"{unity_data_dirs[0]}/")

        # Unreal 典型特征：Engine/Binaries 或 *-Win64-Shipping.exe / GameUserSettings.ini
        if engine == "unknown":
            has_engine_binaries = (base_dir / "Engine" / "Binaries").is_dir() or (base_dir.parent / "Engine" / "Binaries").is_dir()
            has_ue_sub = any(
                (base_dir / d / "Binaries" / "Win64").is_dir()
                or (base_dir / d / "Content" / "Paks").is_dir()
                for d in dirs
            )
            if has_engine_binaries or has_ue_sub or "shipping.exe" in exe_name_low:
                engine = "unreal"
                if has_engine_binaries:
                    evidence.append("Engine/Binaries")
                if has_ue_sub:
                    evidence.append("Content/Paks 或 Binaries/Win64")
                if "shipping.exe" in exe_name_low:
                    evidence.append("*-Shipping.exe")

        # 启动器风险提示：入口名带 launcher / updater / hyp，或目录下另有 games 子目录
        if any(h in exe_name_low for h in _LAUNCHER_NAME_HINTS) or "games" in dirs:
            has_launcher_risk = True
            warnings.append("检测到入口可能为启动器 (Launcher)；直接传参未必透传给游戏本体，建议开启 Win32 窗口校准兜底或从启动后进程反查参数。")

    if resolved["is_shortcut"] and resolved["shortcut_args"]:
        evidence.append(f".lnk 自带参数: {resolved['shortcut_args']}")

    suggestions = (
        list(_UNITY_SAFE_SUGGESTIONS)
        if engine == "unity"
        else list(_UNREAL_SAFE_SUGGESTIONS)
        if engine == "unreal"
        else []
    )

    return {
        "engine": engine,
        "engine_label": {
            "unity": "Unity 引擎",
            "unreal": "Unreal (UE) 引擎",
            "unknown": "未识别 (自定义/自研引擎)",
        }.get(engine, engine),
        "target_exe": target_exe,
        "working_dir": resolved["working_dir"],
        "is_shortcut": bool(resolved["is_shortcut"]),
        "shortcut_args": resolved["shortcut_args"],
        "has_launcher_risk": has_launcher_risk,
        "warnings": warnings,
        "evidence": evidence,
        "suggestions": suggestions,
    }


def _build_engine_preset_tokens(engine: str, win_cfg: WindowControlConfig) -> List[str]:
    """根据引擎类型与 WindowControlConfig 生成标准 CLI 参数片段"""
    mode = (win_cfg.window_mode or "keep").strip().lower()
    w = win_cfg.target_width
    h = win_cfg.target_height
    mon = win_cfg.target_monitor
    tokens: List[str] = []

    if engine == "unity":
        if mode == "borderless":
            tokens.extend(["-popupwindow", "-screen-fullscreen", "0"])
        elif mode == "windowed":
            tokens.extend(["-screen-fullscreen", "0"])
        elif mode == "fullscreen":
            tokens.extend(["-screen-fullscreen", "1"])
        if w > 0 and h > 0:
            tokens.extend(["-screen-width", str(w), "-screen-height", str(h)])
        if mon > 0:
            tokens.extend(["-monitor", str(mon)])
    elif engine == "unreal":
        if mode == "borderless":
            tokens.append("-borderless")
        elif mode == "windowed":
            tokens.append("-windowed")
        elif mode == "fullscreen":
            tokens.append("-fullscreen")
        if w > 0 and h > 0:
            tokens.extend([f"-ResX={w}", f"-ResY={h}"])

    return tokens


def build_pc_window_cli_args(
    win_cfg: Optional[WindowControlConfig],
    detected_engine: str = "unknown",
) -> List[str]:
    """结合窗口控制预设与引擎指纹构建安全的 PC 启动命令行参数列表"""
    if win_cfg is None:
        return []
    args_mode = (win_cfg.launch_args_mode or "preset").strip().lower()
    if args_mode == "none":
        return []

    custom_tokens = split_safe_command(win_cfg.custom_launch_args or "")
    if args_mode == "custom":
        return custom_tokens

    hint = (win_cfg.engine_hint or "auto").strip().lower()
    effective_engine = detected_engine if hint == "auto" else hint
    preset_tokens = _build_engine_preset_tokens(effective_engine, win_cfg)
    if not custom_tokens:
        return preset_tokens
    return [*preset_tokens, *custom_tokens]


def format_windows_cmdline_args(args: List[str]) -> str:
    """将参数列表格式化为适合 ShellExecuteW lpParameters 的安全参数串"""
    if not args:
        return ""
    if os.name == "nt":
        return subprocess.list2cmdline(args)
    import shlex

    return shlex.join(args)


def _is_sensitive_arg_token(token: str) -> bool:
    low = (token or "").strip().lower()
    if not low:
        return False
    key_part = low.split("=", 1)[0].lstrip("-/")
    return any(k in key_part for k in _SENSITIVE_PARAM_KEYS)


def _redact_sensitive_token(token: str) -> str:
    if "=" in token:
        k, _ = token.split("=", 1)
        return f"{k}=***"
    return f"{token[:6]}***" if len(token) > 6 else "***"


def classify_cmdline_tokens(raw_tokens: List[str]) -> Dict[str, Any]:
    """将运行中进程抓取的命令行拆分为安全窗口参数、其他业务参数与脱敏凭据"""
    safe_args: List[str] = []
    other_args: List[str] = []
    redacted_args: List[str] = []

    i = 0
    while i < len(raw_tokens):
        tok = raw_tokens[i].strip()
        if not tok:
            i += 1
            continue
        low = tok.lower()

        if _is_sensitive_arg_token(tok):
            redacted_args.append(_redact_sensitive_token(tok))
            # 形如 --token <value> 的成对敏感参数一并遮蔽
            if "=" not in tok and i + 1 < len(raw_tokens) and not raw_tokens[i + 1].startswith(("-", "/")):
                redacted_args.append("***")
                i += 2
                continue
            i += 1
            continue

        # 形如 -screen-width 1280 的键值参数
        if low in ("-screen-width", "-screen-height", "-screen-fullscreen", "-monitor") and i + 1 < len(raw_tokens):
            nxt = raw_tokens[i + 1].strip()
            safe_args.extend([tok, nxt])
            i += 2
            continue

        if low in _SAFE_WINDOW_RENDER_FLAGS or any(low.startswith(p) for p in _SAFE_KEY_PREFIXES):
            safe_args.append(tok)
        else:
            other_args.append(tok)
        i += 1

    return {
        "safe_args": safe_args,
        "safe_args_str": " ".join(safe_args),
        "other_args": other_args,
        "other_args_str": " ".join(other_args),
        "redacted_args": redacted_args,
        "has_redacted": bool(redacted_args),
    }


def probe_running_pc_process_cmdlines(
    exec_path: str = "",
    process_names: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    """抓取匹配当前配置的运行中 PC 游戏进程命令行（自动脱敏敏感凭据）"""
    if psutil is None:
        return []

    resolved = resolve_pc_launch_target(exec_path)
    target_exe = resolved["target_exe"]
    target_posix = norm_posix_path(target_exe) if target_exe else ""
    target_dir = os.path.dirname(target_posix).rstrip("/") if target_posix else ""
    target_bname = os.path.basename(target_posix).lower() if target_posix.endswith(".exe") else ""

    wanted_names = {
        os.path.basename(p.strip()).lower()
        for p in (process_names or [])
        if p and p.strip()
    }
    if target_bname:
        wanted_names.add(target_bname)

    curr_pid = os.getpid()
    matches: List[Dict[str, Any]] = []

    try:
        for proc in psutil.process_iter(["pid", "name", "exe", "cmdline"]):
            try:
                info = proc.info
                pid = int(info.get("pid") or 0)
                pname = str(info.get("name") or "")
                low = pname.lower()
                if pid <= 0 or pid == curr_pid or not low.endswith(".exe"):
                    continue
                exe_posix = norm_posix_path(info.get("exe") or "")
                is_exact = bool(target_posix and exe_posix == target_posix)
                is_same_dir = bool(target_dir and is_safe_anchor_dir(target_dir) and exe_posix.startswith(target_dir + "/"))
                is_named = low in wanted_names
                if not (is_exact or is_same_dir or is_named):
                    continue

                raw_cmd = info.get("cmdline") or []
                arg_tokens = [str(x) for x in raw_cmd[1:]] if len(raw_cmd) > 1 else []
                classified = classify_cmdline_tokens(arg_tokens)
                matches.append({
                    "pid": pid,
                    "name": pname,
                    "has_safe_args": bool(classified["safe_args"]),
                    "safe_args": classified["safe_args"],
                    "has_redacted": bool(classified["has_redacted"]),
                })
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue
    except Exception:
        pass

    return matches


def probe_pc_launch_profile(
    exec_path: str = "",
    process_names: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """综合静态引擎指纹与运行态进程命令行，输出 PC 游戏参数自查报告"""
    fingerprint = detect_pc_engine_fingerprint(exec_path)
    live_cmdlines = probe_running_pc_process_cmdlines(exec_path=exec_path, process_names=process_names)

    return {
        "success": True,
        "fingerprint": fingerprint,
        "live_processes": live_cmdlines,
    }
