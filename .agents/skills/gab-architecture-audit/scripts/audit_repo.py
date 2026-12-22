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
from typing import Any, Dict, List, Optional, Set, Tuple

try:
    import tomllib as _tomllib
except ImportError:
    _tomllib = None

ROOT_DIR = Path(__file__).resolve().parents[4]

FORBIDDEN_LEGACY_PATHS = (
    "gab/web/app.js",
    "gab/web/tailwind.css",
    "gab/web/tailwind-input.css",
    "tailwind.config.js",
    "scripts/build_css.bat",
)

ROOT_MD_WHITELIST: Set[str] = {"README.md", "AGENTS.md", "CHANGELOG.md"}

PERSONAL_PATH_PATTERNS: Tuple[re.Pattern[str], ...] = (
    re.compile(r"(?i)\b[fF]:[\\/]python[\\/]?"),
    re.compile(r"(?i)\b[jJ]:[\\/]GameAutomationBox(?:\b|[\\/])"),
    re.compile(r"(?i)\b[jJ]:[\\/]_worktrees(?:\b|[\\/])"),
    re.compile(r"(?i)\b[dD]:[\\/]GameAutomationBox(?:\b|[\\/])"),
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
    "PyInstaller": "pyinstaller",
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

    pyproject = ROOT_DIR / "pyproject.toml"
    if pyproject.exists():
        m = re.search(r'^version\s*=\s*"([^"]+)"', pyproject.read_text(encoding="utf-8"), re.MULTILINE)
        if m:
            versions["pyproject.toml"] = m.group(1).strip()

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
    if len(versions) < 5 or len(unique) != 1:
        errors.append(f"[VERSION DRIFT] 5 处版本号不一致: {versions}")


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


def check_docs_consistency(errors: List[str], root_dir: Path = ROOT_DIR) -> None:
    """校验 README.md / docs/WORKFLOW_GUIDE.md 与仓库规范及脚本的一致性，防止硬编码数字与适配器清单漂移。"""
    readme_path = root_dir / "README.md"
    specs_dir = root_dir / "gab" / "adapters" / "specs"
    if readme_path.exists():
        readme_text = readme_path.read_text(encoding="utf-8")
        if specs_dir.is_dir():
            spec_names = sorted(p.name for p in specs_dir.glob("*.yml") if p.is_file())
            missing_specs = [name for name in spec_names if name not in readme_text]
            if missing_specs:
                errors.append(
                    f"[DOCS DRIFT] README.md 适配器列表缺少以下已入库规范: {', '.join(missing_specs)}"
                )

        if re.search(r"GameAutomationBox_v\d+\.\d+\.\d+\.zip", readme_text):
            errors.append("[DOCS DRIFT] README.md 存在硬编码压缩包版本号，请改用占位符 GameAutomationBox_vX.Y.Z.zip")
        if re.search(r"共\s*\d+\s*项测试", readme_text):
            errors.append("[DOCS DRIFT] README.md 存在硬编码测试数量，请改为通用套件描述")
        if re.search(r"bump_version\.py\s+v?\d+\.\d+\.\d+", readme_text):
            errors.append("[DOCS DRIFT] README.md 的 bump_version.py 示例存在硬编码版本号，请改用占位符 X.Y.Z")

    workflow_path = root_dir / "docs" / "WORKFLOW_GUIDE.md"
    if workflow_path.exists():
        workflow_text = workflow_path.read_text(encoding="utf-8")
        if re.search(r"4\s*(?:个文件中的版本号|个版本号|处版本号)", workflow_text):
            errors.append("[DOCS DRIFT] docs/WORKFLOW_GUIDE.md 存在过时的“4 处/4 个版本号”表述，请与 5 处版本号清单保持一致")


def _iter_tracked_markdown_files(root_dir: Path) -> List[Path]:
    """优先列出 Git 已跟踪的 Markdown 文件；非 Git 目录回退为目录扫描。"""
    try:
        proc = subprocess.run(
            ["git", "ls-files", "-z", "--", "*.md"],
            cwd=str(root_dir),
            capture_output=True,
        )
    except OSError:
        proc = None

    files: List[Path] = []
    if proc is not None and proc.returncode == 0:
        for rel in proc.stdout.decode("utf-8", errors="replace").split("\0"):
            rel = rel.strip()
            if not rel:
                continue
            candidate = root_dir / rel
            if candidate.is_file():
                files.append(candidate)
    if files:
        return files

    skipped_parts = {".git", "node_modules", ".venv", "build", "dist"}
    return sorted(
        p
        for p in root_dir.rglob("*.md")
        if p.is_file()
        and not any(part in skipped_parts for part in p.relative_to(root_dir).parts)
    )


def check_repo_hygiene(errors: List[str], root_dir: Path = ROOT_DIR) -> None:
    """校验开源仓库卫生：根 LICENSE、根 Markdown 白名单与文档个人机器路径禁令。"""
    if not (root_dir / "LICENSE").is_file():
        errors.append("[HYGIENE] 根目录缺少 LICENSE 文件")

    if root_dir.is_dir():
        for entry in sorted(root_dir.iterdir()):
            if entry.is_file() and entry.suffix.lower() == ".md" and entry.name not in ROOT_MD_WHITELIST:
                errors.append(f"[HYGIENE] 根目录存在白名单外的 Markdown 文档: {entry.name}（应仅保留 README.md / AGENTS.md / CHANGELOG.md）")

    for md_path in _iter_tracked_markdown_files(root_dir):
        rel = md_path.relative_to(root_dir).as_posix()
        if rel.startswith("docs/archive/"):
            continue
        text = md_path.read_text(encoding="utf-8", errors="replace")
        for line_no, line in enumerate(text.splitlines(), start=1):
            if any(pat.search(line) for pat in PERSONAL_PATH_PATTERNS):
                errors.append(f"[HYGIENE] {rel}:{line_no} 包含硬编码个人机器路径，请改用相对路径或通用命令")


def _norm_pkg_name(spec: str) -> str:
    base = re.split(r"[<>=!~;\[\s]", spec.strip(), maxsplit=1)[0]
    return base.strip().lower().replace("_", "-")


def _parse_pyproject_dep_specs(pyproject: Path) -> Tuple[List[str], List[str]]:
    raw = pyproject.read_text(encoding="utf-8")
    if _tomllib is not None:
        data: Dict[str, Any] = _tomllib.loads(raw)
        proj = data.get("project") or {}
        runtime = [str(s).strip() for s in (proj.get("dependencies") or []) if str(s).strip()]
        opt = proj.get("optional-dependencies") or {}
        dev: List[str] = []
        for group_items in opt.values():
            if isinstance(group_items, list):
                dev.extend(str(s).strip() for s in group_items if str(s).strip())
        return runtime, dev

    def _extract_array(key: str) -> List[str]:
        m = re.search(rf"^{re.escape(key)}\s*=\s*\[(.*?)\]", raw, re.MULTILINE | re.DOTALL)
        if not m:
            return []
        return [item.strip() for item in re.findall(r'"([^"]+)"', m.group(1)) if item.strip()]

    return _extract_array("dependencies"), _extract_array("dev")


def _parse_pyproject_deps(pyproject: Path) -> Tuple[Set[str], Set[str]]:
    runtime_specs, dev_specs = _parse_pyproject_dep_specs(pyproject)
    return {_norm_pkg_name(s) for s in runtime_specs}, {_norm_pkg_name(s) for s in dev_specs}


def check_dependency_upper_bounds(warnings: List[str], root_dir: Path = ROOT_DIR) -> None:
    """检查 pyproject.toml 与 requirements.txt 是否为依赖声明了兼容上界 (< / == / ~=)"""
    pyproject = root_dir / "pyproject.toml"
    if not pyproject.exists():
        return
    runtime_specs, dev_specs = _parse_pyproject_dep_specs(pyproject)
    unbounded: List[str] = []
    for spec in runtime_specs + dev_specs:
        ver_part = spec.split(";", 1)[0].strip()
        if not any(op in ver_part for op in ("<", "==", "~=")):
            unbounded.append(_norm_pkg_name(ver_part))
    if unbounded:
        warnings.append(
            f"[DEPS UNBOUNDED] pyproject.toml 以下依赖缺少版本上界约束 (<next_major>): {', '.join(sorted(set(unbounded)))}"
        )

    req_file = root_dir / "requirements.txt"
    if req_file.exists():
        req_lines = [
            line.strip()
            for line in req_file.read_text(encoding="utf-8").splitlines()
            if line.strip() and not line.lstrip().startswith("#")
        ]
        if set(req_lines) != set(runtime_specs):
            warnings.append("[DEPS SPEC DRIFT] requirements.txt 与 pyproject.toml 的版本约束表达式未完全对齐")


def _collect_third_party_imports(py_files: List[Path], errors: List[str]) -> Set[str]:
    third_party: Set[str] = set()
    for py_file in py_files:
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
    return third_party


def check_python_dependencies(errors: List[str], warnings: List[str]) -> None:
    pyproject = ROOT_DIR / "pyproject.toml"
    if not pyproject.exists():
        errors.append("[DEPS] 缺少 pyproject.toml Python 依赖清单")
        return

    runtime_deps, dev_deps = _parse_pyproject_deps(pyproject)
    runtime_py = sorted((ROOT_DIR / "gab").rglob("*.py"))
    if (ROOT_DIR / "run_gab.py").is_file():
        runtime_py.append(ROOT_DIR / "run_gab.py")

    for mod in sorted(_collect_third_party_imports(runtime_py, errors)):
        pypi = _norm_pkg_name(IMPORT_TO_PYPI.get(mod, mod))
        if pypi not in runtime_deps:
            errors.append(f"[UNDECLARED DEP] 运行时导入了 '{mod}' (PyPI: {pypi})，但未在 pyproject.toml dependencies 中声明")

    scripts_py = sorted((ROOT_DIR / "scripts").rglob("*.py")) if (ROOT_DIR / "scripts").exists() else []
    for mod in sorted(_collect_third_party_imports(scripts_py, errors)):
        pypi = _norm_pkg_name(IMPORT_TO_PYPI.get(mod, mod))
        if pypi not in (runtime_deps | dev_deps):
            errors.append(f"[UNDECLARED DEP] scripts/ 导入了 '{mod}' (PyPI: {pypi})，但未在 pyproject.toml 中声明")

    req_file = ROOT_DIR / "requirements.txt"
    if not req_file.exists():
        warnings.append("[DEPS] 建议保留根目录 requirements.txt 方便快速 pip install")
    else:
        req_pkgs = {
            _norm_pkg_name(line)
            for line in req_file.read_text(encoding="utf-8").splitlines()
            if line.strip() and not line.lstrip().startswith("#")
        }
        if req_pkgs != runtime_deps:
            missing_in_req = sorted(runtime_deps - req_pkgs)
            extra_in_req = sorted(req_pkgs - runtime_deps)
            errors.append(
                f"[DEPS DRIFT] requirements.txt 与 pyproject.toml 不一致 (缺少={missing_in_req}, 多余={extra_in_req})"
            )


def check_shell_true(warnings: List[str]) -> None:
    hits: List[str] = []
    targets = sorted((ROOT_DIR / "gab").rglob("*.py"))
    if (ROOT_DIR / "run_gab.py").is_file():
        targets.append(ROOT_DIR / "run_gab.py")
    if (ROOT_DIR / "scripts").exists():
        targets.extend(sorted((ROOT_DIR / "scripts").rglob("*.py")))
    for py_file in targets:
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
        if rel.startswith("gab/web/dist/"):
            continue
        if any(seg in rel for seg in ("__pycache__", "node_modules", "assets/")):
            continue
        lines = len(path.read_text(encoding="utf-8", errors="replace").splitlines())
        if lines >= LINE_WARN_THRESHOLD:
            oversized.append((lines, rel))

    for lines, rel in sorted(oversized, reverse=True):
        level = "ALERT >1200" if lines >= LINE_ALERT_THRESHOLD else "WARN >800"
        warnings.append(f"[SIZE {level}] {rel}: {lines} 行，建议按职责拆分子模块")


def check_inline_style_debt(warnings: List[str]) -> None:
    pat = re.compile(r'\bstyle\s*=\s*(?:"([^"]*)"|\'([^\']*)\')')
    web_root = ROOT_DIR / "gab" / "web"
    dist_root = web_root / "dist"
    targets = sorted(web_root.rglob("*.html")) + sorted(web_root.rglob("*.js"))
    total = 0
    breakdown: List[str] = []
    for path in targets:
        if not path.is_file() or path.name == "sw.js":
            continue
        if path.is_relative_to(dist_root):
            continue
        cnt = 0
        for m in pat.finditer(path.read_text(encoding="utf-8")):
            style_val = m.group(1) if m.group(1) is not None else (m.group(2) or "")
            if "${" not in style_val:
                cnt += 1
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
    check_docs_consistency(errors)
    check_repo_hygiene(errors)
    check_python_dependencies(errors, warnings)
    check_dependency_upper_bounds(warnings)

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
