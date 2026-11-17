# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 仓库架构健康度与防腐审计工具
支持：
- --scope local : 检查当前 Git 变更集与基础硬红线
- --scope global: 全量审计模块体量、内联样式债务、依赖一致性、文档链接、版本号与安全性
- --ci          : CI 门禁模式（跳过本地 bin/ 时间戳等环境相关告警）
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Set, Tuple

ROOT_DIR = Path(__file__).resolve().parents[4]

FORBIDDEN_LEGACY_PATHS = (
    "gab/web/app.js",
    "gab/web/tailwind.css",
    "gab/web/tailwind-input.css",
    "tailwind.config.js",
    "scripts/build_css.bat",
)

# 已知映射到 PyPI 包名的 Python 导入模块名
IMPORT_TO_PYPI = {
    "PIL": "pillow",
    "yaml": "pyyaml",
    "win32com": "pywin32",
    "win32con": "pywin32",
    "win32gui": "pywin32",
    "pythoncom": "pywin32",
    "fastapi": "fastapi",
    "uvicorn": "uvicorn",
    "pydantic": "pydantic",
    "psutil": "psutil",
    "requests": "requests",
}

STDLIB_NAMES: Set[str] = getattr(sys, "stdlib_module_names", set()) | {
    "tkinter",
    "winreg",
    "msvcrt",
}

LINE_WARN_THRESHOLD = 800
LINE_ALERT_THRESHOLD = 1200


def _run_git(args: List[str]) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return proc.stdout if proc.returncode == 0 else ""


def check_forbidden_legacy(errors: List[str]) -> None:
    for rel in FORBIDDEN_LEGACY_PATHS:
        if (ROOT_DIR / rel).exists():
            errors.append(f"[LEGACY ASSET] 发现已废弃的遗留文件: {rel}")


def check_batch_ascii(errors: List[str]) -> None:
    for bat in sorted(ROOT_DIR.rglob("*.bat")) + sorted(ROOT_DIR.rglob("*.cmd")):
        if any(part in ("node_modules", "dist", "build", ".git", "frontend") for part in bat.parts):
            continue
        raw = bat.read_bytes()
        non_ascii = [(i + 1) for i, line in enumerate(raw.splitlines()) if any(b > 127 for b in line)]
        if non_ascii:
            rel = bat.relative_to(ROOT_DIR).as_posix()
            errors.append(f"[BAT NON-ASCII] {rel} 第 {non_ascii[:5]} 行包含非 ASCII 字符，违反 AGENTS.md 第 5 节")


def check_version_parity(errors: List[str]) -> None:
    versions: Dict[str, str] = {}

    pkg = ROOT_DIR / "package.json"
    if pkg.exists():
        try:
            versions["package.json"] = str(json.loads(pkg.read_text(encoding="utf-8")).get("version", "")).strip()
        except Exception as exc:
            errors.append(f"[VERSION] 解析 package.json 失败: {exc}")

    cargo = ROOT_DIR / "src-tauri" / "Cargo.toml"
    if cargo.exists():
        m = re.search(r'^version\s*=\s*"([^"]+)"', cargo.read_text(encoding="utf-8"), re.MULTILINE)
        if m:
            versions["src-tauri/Cargo.toml"] = m.group(1).strip()

    tauri_conf = ROOT_DIR / "src-tauri" / "tauri.conf.json"
    if tauri_conf.exists():
        try:
            versions["src-tauri/tauri.conf.json"] = str(
                json.loads(tauri_conf.read_text(encoding="utf-8")).get("version", "")
            ).strip()
        except Exception as exc:
            errors.append(f"[VERSION] 解析 tauri.conf.json 失败: {exc}")

    index_html = ROOT_DIR / "gab" / "web" / "index.html"
    if index_html.exists():
        m = re.search(r'<span class="badge-version">\s*v?([^<\s]+)\s*</span>', index_html.read_text(encoding="utf-8"))
        if m:
            versions["gab/web/index.html"] = m.group(1).strip()

    unique = set(versions.values())
    if len(versions) < 4 or len(unique) != 1:
        errors.append(f"[VERSION DRIFT] 4 处版本号不一致: {versions}")


def check_agents_links(errors: List[str]) -> None:
    agents = ROOT_DIR / "AGENTS.md"
    if not agents.exists():
        errors.append("[DOCS] 缺少根目录 AGENTS.md")
        return
    text = agents.read_text(encoding="utf-8")
    link_re = re.compile(r"\]\(\./([^)#\s]+)\)")
    for m in link_re.finditer(text):
        rel = m.group(1).rstrip("/")
        if "*" in rel:
            parent = ROOT_DIR / Path(rel).parent
            if not parent.exists():
                errors.append(f"[AGENTS BROKEN LINK] 目录不存在: ./{rel}")
            continue
        if not (ROOT_DIR / rel).exists():
            errors.append(f"[AGENTS BROKEN LINK] AGENTS.md 引用路径不存在: ./{rel}")


def check_python_dependencies(errors: List[str], warnings: List[str]) -> None:
    pyproject = ROOT_DIR / "pyproject.toml"
    if not pyproject.exists():
        errors.append("[DEPS] 缺少 pyproject.toml Python 依赖清单")
        return

    pyproject_text = pyproject.read_text(encoding="utf-8").lower()
    third_party: Set[str] = set()
    for py_file in (ROOT_DIR / "gab").rglob("*.py"):
        try:
            tree = ast.parse(py_file.read_text(encoding="utf-8"))
        except SyntaxError as exc:
            errors.append(f"[SYNTAX] {py_file.relative_to(ROOT_DIR)}: {exc}")
            continue
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    top = alias.name.split(".")[0]
                    if top != "gab" and top not in STDLIB_NAMES:
                        third_party.add(top)
            elif isinstance(node, ast.ImportFrom) and node.module:
                top = node.module.split(".")[0]
                if top != "gab" and top not in STDLIB_NAMES:
                    third_party.add(top)

    for mod in sorted(third_party):
        pypi = IMPORT_TO_PYPI.get(mod, mod).lower()
        if pypi not in pyproject_text:
            errors.append(f"[UNDECLARED DEP] gab/ 导入了 '{mod}' (PyPI: {pypi})，但未在 pyproject.toml 中声明")

    if not (ROOT_DIR / "requirements.txt").exists():
        warnings.append("[DEPS] 建议保留根目录 requirements.txt 方便快速 pip install")


def check_shell_true(warnings: List[str]) -> None:
    hits: List[str] = []
    for py_file in sorted((ROOT_DIR / "gab").rglob("*.py")):
        for idx, line in enumerate(py_file.read_text(encoding="utf-8").splitlines(), start=1):
            if "shell=True" in line and not line.lstrip().startswith("#"):
                hits.append(f"{py_file.relative_to(ROOT_DIR).as_posix()}:{idx}")
    if hits:
        warnings.append(f"[SECURITY] 发现 {len(hits)} 处 shell=True 调用: {', '.join(hits[:8])}")


def check_file_sizes(warnings: List[str], target_paths: List[Path] | None = None) -> None:
    roots = target_paths if target_paths is not None else (
        list((ROOT_DIR / "gab").rglob("*.py"))
        + list((ROOT_DIR / "gab" / "web").rglob("*.js"))
        + list((ROOT_DIR / "gab" / "web").rglob("*.css"))
        + list((ROOT_DIR / "gab" / "web").rglob("*.html"))
    )
    oversized: List[Tuple[int, str]] = []
    for path in roots:
        if not path.is_file():
            continue
        rel = path.relative_to(ROOT_DIR).as_posix()
        if any(seg in rel for seg in ("__pycache__", "node_modules", "assets/")):
            continue
        lines = len(path.read_text(encoding="utf-8", errors="replace").splitlines())
        if lines >= LINE_WARN_THRESHOLD:
            oversized.append((lines, rel))

    for lines, rel in sorted(oversized, reverse=True):
        level = "ALERT >1200" if lines >= LINE_ALERT_THRESHOLD else "WARN >800"
        warnings.append(f"[SIZE {level}] {rel}: {lines} 行，建议按职责拆分子模块")


def check_inline_style_debt(warnings: List[str]) -> None:
    pat = re.compile(r'\bstyle\s*=\s*"([^"]*)"')
    web_root = ROOT_DIR / "gab" / "web"
    targets = [web_root / "index.html", web_root / "mobile.html", web_root / "mobile.js"]
    targets.extend(sorted((web_root / "js").rglob("*.js")))
    total = 0
    breakdown: List[str] = []
    for path in targets:
        if not path.is_file():
            continue
        cnt = sum(1 for m in pat.finditer(path.read_text(encoding="utf-8")) if "${" not in m.group(1))
        if cnt > 0:
            total += cnt
            breakdown.append(f"{path.relative_to(web_root).as_posix()}={cnt}")
    if total > 0:
        warnings.append(f"[INLINE STYLE DEBT] 前端存量静态内联样式共 {total} 处 ({', '.join(breakdown)})")


def check_tauri_freshness(warnings: List[str], is_ci: bool) -> None:
    if is_ci:
        return
    exe = ROOT_DIR / "bin" / "GameAutomationBox.exe"
    src_dir = ROOT_DIR / "src-tauri" / "src"
    if not exe.exists() or not src_dir.exists():
        return
    exe_mtime = exe.stat().st_mtime
    newer = [
        p.relative_to(ROOT_DIR).as_posix()
        for p in src_dir.rglob("*.rs")
        if p.stat().st_mtime > exe_mtime
    ]
    if newer:
        warnings.append(
            f"[TAURI STALE] {', '.join(newer)} 修改时间晚于 bin/GameAutomationBox.exe，发版前请运行 py scripts/build_desktop.py"
        )


def check_local_changes_hint(warnings: List[str]) -> List[Path]:
    out = _run_git(["status", "--porcelain"])
    changed_paths: List[Path] = []
    touched_modules = False
    for line in out.splitlines():
        if not line.strip():
            continue
        rel = line[3:].strip().split(" -> ")[-1]
        if rel.startswith("data/"):
            continue
        p = ROOT_DIR / rel
        if p.is_file():
            changed_paths.append(p)
        if rel.startswith(("gab/", "src-tauri/", "scripts/")):
            touched_modules = True
    if touched_modules and not any(p.name == "AGENTS.md" for p in changed_paths):
        warnings.append("[SYNC REMINDER] 本次修改了核心源码目录，如涉及模块增删或拆分请同步更新 AGENTS.md 第 1 节")
    return changed_paths


def main() -> int:
    parser = argparse.ArgumentParser(description="GAB 仓库架构健康度与防腐审计")
    parser.add_argument("--scope", choices=("local", "global"), default="global", help="审计范围")
    parser.add_argument("--ci", action="store_true", help="CI 门禁模式")
    args = parser.parse_args()

    errors: List[str] = []
    warnings: List[str] = []

    check_forbidden_legacy(errors)
    check_batch_ascii(errors)
    check_version_parity(errors)
    check_agents_links(errors)
    check_python_dependencies(errors, warnings)

    if args.scope == "local":
        changed = check_local_changes_hint(warnings)
        check_file_sizes(warnings, changed)
        check_shell_true(warnings)
    else:
        check_file_sizes(warnings)
        check_inline_style_debt(warnings)
        check_shell_true(warnings)
        check_tauri_freshness(warnings, is_ci=args.ci)

    print(f"=== GAB Architecture Audit (scope={args.scope}) ===")
    for w in warnings:
        print(f"WARN  {w}")
    for e in errors:
        print(f"ERROR {e}")

    print(f"Summary: {len(errors)} error(s), {len(warnings)} warning(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
