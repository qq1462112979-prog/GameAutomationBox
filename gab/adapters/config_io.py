# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 适配器安全路径沙箱与结构化配置底层 IO
提供 JSON / YAML / INI / TEXT 格式解析、序列化、原子落盘及目录穿越防护。
"""

from __future__ import annotations

import configparser
import io
import json
import os
import tempfile
from typing import Any, Dict, Tuple

import yaml

SUPPORTED_FORMATS = ("json", "yaml", "yml", "ini", "text")


def normalize_format(fmt: str, path: str = "") -> str:
    norm = (fmt or "").strip().lower()
    if norm == "yml":
        return "yaml"
    if norm in ("json", "yaml", "ini", "text"):
        return norm
    ext = os.path.splitext(path)[1].lower()
    if ext == ".json":
        return "json"
    if ext in (".yml", ".yaml"):
        return "yaml"
    if ext in (".ini", ".cfg", ".conf"):
        return "ini"
    return "text"


def resolve_safe_tool_path(root_dir: str, rel_path: str) -> str:
    """将工具相对路径解析为受限于 root_dir 内部的真实绝对路径，阻止目录穿越及符号链接/联接逃逸"""
    if not root_dir or not rel_path:
        raise ValueError("工具根目录或目标配置路径为空")
    norm_root = os.path.realpath(root_dir.strip('"').strip("'"))
    if os.path.isabs(rel_path):
        raise ValueError(f"配置文件路径必须为相对路径: {rel_path}")
    target = os.path.realpath(os.path.join(norm_root, rel_path))
    try:
        common = os.path.commonpath([os.path.normcase(norm_root), os.path.normcase(target)])
    except ValueError as exc:
        raise ValueError(f"非法路径跨盘符越界: {rel_path}") from exc
    if common != os.path.normcase(norm_root):
        raise ValueError(f"配置文件路径越界至工具目录之外: {rel_path}")
    return target


def read_dotted_value(data: Any, dotted_path: str, default: Any = None) -> Any:
    if not dotted_path:
        return data
    cur = data
    for part in dotted_path.split("."):
        if not part:
            continue
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            return default
    return cur


def write_dotted_value(data: Dict[str, Any], dotted_path: str, value: Any) -> bool:
    if not dotted_path or not isinstance(data, dict):
        return False
    parts = [p for p in dotted_path.split(".") if p]
    if not parts:
        return False
    cur: Dict[str, Any] = data
    for part in parts[:-1]:
        nxt = cur.get(part)
        if not isinstance(nxt, dict):
            nxt = {}
            cur[part] = nxt
        cur = nxt
    cur[parts[-1]] = value
    return True


def _ini_to_dict(raw_text: str) -> Dict[str, Dict[str, str]]:
    cp = configparser.ConfigParser(interpolation=None)
    cp.optionxform = lambda optionstr: optionstr
    cp.read_string(raw_text or "")
    out: Dict[str, Dict[str, str]] = {}
    if cp.defaults():
        out["DEFAULT"] = dict(cp.defaults())
    for sec in cp.sections():
        out[sec] = dict(cp.items(sec, raw=True))
    return out


def _dict_to_ini_text(data: Dict[str, Any]) -> str:
    cp = configparser.ConfigParser(interpolation=None)
    cp.optionxform = lambda optionstr: optionstr
    for sec, vals in (data or {}).items():
        if not isinstance(vals, dict):
            continue
        if sec == "DEFAULT":
            for k, v in vals.items():
                cp["DEFAULT"][str(k)] = "" if v is None else str(v)
        else:
            cp.add_section(sec)
            for k, v in vals.items():
                cp[sec][str(k)] = "" if v is None else str(v)
    buf = io.StringIO()
    cp.write(buf)
    return buf.getvalue()


def parse_config_text(raw_text: str, fmt: str) -> Any:
    norm_fmt = normalize_format(fmt)
    if norm_fmt == "json":
        return json.loads(raw_text) if raw_text.strip() else {}
    if norm_fmt == "yaml":
        loaded = yaml.safe_load(raw_text)
        return {} if loaded is None else loaded
    if norm_fmt == "ini":
        return _ini_to_dict(raw_text)
    return raw_text


def serialize_config_data(data: Any, fmt: str) -> str:
    norm_fmt = normalize_format(fmt)
    if norm_fmt == "json":
        return json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    if norm_fmt == "yaml":
        return yaml.safe_dump(data, allow_unicode=True, sort_keys=False, default_flow_style=False)
    if norm_fmt == "ini":
        if not isinstance(data, dict):
            raise ValueError("INI 配置数据必须为节(Section)映射字典")
        return _dict_to_ini_text(data)
    return str(data if data is not None else "")


def read_structured_file(abs_path: str, fmt: str) -> Tuple[Any, str]:
    with open(abs_path, "r", encoding="utf-8-sig") as f:
        raw_text = f.read()
    return parse_config_text(raw_text, fmt), raw_text


def write_bytes_atomic(abs_path: str, payload: bytes) -> None:
    parent = os.path.dirname(abs_path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".gab_cfg_", suffix=".tmp", dir=parent or None)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(payload)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, abs_path)
    except Exception:
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except Exception:
            pass
        raise


def write_structured_file_atomic(abs_path: str, fmt: str, data: Any) -> str:
    text = serialize_config_data(data, fmt)
    parse_config_text(text, fmt)
    write_bytes_atomic(abs_path, text.encode("utf-8"))
    return text

