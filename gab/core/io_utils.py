# -*- coding: utf-8 -*-
"""
通用 IO、压缩包与本机 HTTP 探活原语 (Shared IO & Local HTTP Utilities)
收拢原子写入、Zip Slip 安全解压、无代理本机 HTTP 请求及版本元数据读取。
"""

import json
import os
import tempfile
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Dict, Optional, Tuple, Union

PathLike = Union[str, os.PathLike[str]]


def write_bytes_atomic(path: PathLike, payload: bytes) -> None:
    """原子写入二进制数据：先落同目录临时文件并 fsync，再通过 os.replace 替换目标"""
    target = os.fspath(path)
    parent = os.path.dirname(target)
    if parent:
        os.makedirs(parent, exist_ok=True)
    name = os.path.basename(target) or "tmp"
    fd, tmp_path = tempfile.mkstemp(prefix=f".{name}.", suffix=".tmp", dir=parent or None)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(payload)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, target)
    except Exception:
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except Exception:
            pass
        raise


def write_text_atomic(path: PathLike, text: str, encoding: str = "utf-8") -> None:
    """原子写入文本文件：统一复用 write_bytes_atomic"""
    write_bytes_atomic(path, text.encode(encoding))


def safe_extract_zip(zip_path: PathLike, extract_dir: PathLike, *, verify_crc: bool = False) -> None:
    """校验 Zip Slip 越界路径（并可选校验 CRC）后安全解压到目标目录"""
    extract_real = os.path.realpath(os.fspath(extract_dir))
    extract_norm = os.path.normcase(extract_real)

    with zipfile.ZipFile(zip_path, "r") as zf:
        if verify_crc:
            bad_member = zf.testzip()
            if bad_member is not None:
                raise RuntimeError(f"压缩包损坏或 CRC 校验失败: {bad_member}")
        for member in zf.infolist():
            dest_real = os.path.realpath(os.path.join(extract_real, member.filename))
            dest_norm = os.path.normcase(dest_real)
            try:
                common = os.path.commonpath([extract_norm, dest_norm])
            except ValueError as exc:
                raise RuntimeError(f"压缩包包含非法越界路径: {member.filename}") from exc
            if common != extract_norm:
                raise RuntimeError(f"压缩包包含非法越界路径: {member.filename}")
        zf.extractall(extract_real)


def resolve_extracted_payload_dir(extract_dir: PathLike, strip_top_dir: str = "auto") -> Path:
    """根据 strip_top_dir 策略（auto/never）解析解压后的有效载荷根目录，自动忽略 __MACOSX"""
    base = Path(extract_dir)
    mode = (strip_top_dir or "auto").strip().lower()
    if mode == "never":
        return base
    entries = [p for p in base.iterdir() if p.name != "__MACOSX"]
    if len(entries) == 1 and entries[0].is_dir():
        return entries[0]
    return base


def build_no_proxy_opener() -> urllib.request.OpenerDirector:
    """构造显式绕过系统代理的本机 urllib Opener"""
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def request_local_json(
    url: str,
    *,
    method: str = "GET",
    data: Optional[bytes] = None,
    timeout: float = 1.5,
    user_agent: str = "GAB-Local/1.0",
) -> Tuple[int, Dict[str, Any]]:
    """直连本机 HTTP（绕过系统代理），返回 (status_code, json_dict)"""
    opener = build_no_proxy_opener()
    headers = {"User-Agent": user_agent}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with opener.open(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(body) if body else {}
            except Exception:
                parsed = {}
            return int(resp.status), parsed if isinstance(parsed, dict) else {}
    except urllib.error.HTTPError as e:
        return e.code, {}
    except Exception:
        return 0, {}


def read_app_package_version(base_dir: PathLike, *, fallback: str = "0.0.0") -> str:
    """从 package.json 读取项目统一版本号"""
    pkg_file = Path(base_dir) / "package.json"
    if pkg_file.is_file():
        try:
            data = json.loads(pkg_file.read_text(encoding="utf-8"))
            ver = str(data.get("version") or "").strip()
            if ver:
                return ver
        except Exception:
            pass
    return fallback
