# -*- coding: utf-8 -*-
"""
GAB 前端规范与增量守卫检查脚本 (Frontend Guard)
职责：
1. 对 gab/web/js/**/*.js 执行 ES Module 语法校验，并对 gab/web/mobile.js 执行 JS 语法校验
2. 基于 git diff 检查增量修改（或 --strict 模式下检查全量前端文件）是否违反 AGENTS.md 第 2 节规范：
   - 禁止在 .html / .js 中存在静态内联 style="..." (含动态插值 ${...} 的除外)
   - 禁止存在裸 font-family (应使用 var(--font-sans) / var(--font-mono) / inherit)
   - 修改 styles.css / css/ / tokens.css / js/ 时提醒同步更新 index.html 的 ?v= 缓存参数
"""

import argparse
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import List, Tuple

ROOT_DIR = Path(__file__).resolve().parents[4]
WEB_DIR = ROOT_DIR / "gab" / "web"

STATIC_STYLE_RE = re.compile(r'\bstyle\s*=\s*(?:"([^"]*)"|\'([^\']*)\')')
FONT_FAMILY_RE = re.compile(r"font-family\s*:\s*([^;\"']+)", re.IGNORECASE)


def _is_generated_dist(rel: str) -> bool:
    """判断相对路径是否位于 Vite 构建产物目录 gab/web/dist/ 下"""
    rel_posix = rel.replace("\\", "/")
    return rel_posix == "gab/web/dist" or rel_posix.startswith("gab/web/dist/")


def check_js_syntax(strict: bool = False) -> Tuple[bool, List[str]]:
    """使用 Node.js 对 gab/web/js/ (ES Module) 与移动端/SW 脚本执行语法校验"""
    node_exe = shutil.which("node")
    if not node_exe:
        msg = "[ERROR] --strict 模式要求安装 node 以执行 JS 语法校验" if strict else "[SKIP] 未检测到 node，跳过 JS 语法校验"
        return (not strict), [msg]

    errors: List[str] = []
    js_dir = WEB_DIR / "js"
    for js_file in sorted(js_dir.rglob("*.js")):
        if _is_generated_dist(js_file.relative_to(ROOT_DIR).as_posix()):
            continue
        content = js_file.read_text(encoding="utf-8")
        proc = subprocess.run(
            [node_exe, "--input-type=module", "--check"],
            input=content.encode("utf-8"),
            capture_output=True,
        )
        if proc.returncode != 0:
            err_msg = proc.stderr.decode("utf-8", errors="replace").strip()
            errors.append(f"[SYNTAX ERROR] {js_file.relative_to(ROOT_DIR)}:\n{err_msg}")

    for script_name in ("mobile.js", "mobile_views.js", "mobile_panels.js", "sw.js"):
        script_file = WEB_DIR / script_name
        if script_file.is_file():
            if script_name.startswith("mobile"):
                content = script_file.read_text(encoding="utf-8")
                proc = subprocess.run(
                    [node_exe, "--input-type=module", "--check"],
                    input=content.encode("utf-8"),
                    capture_output=True,
                )
            else:
                proc = subprocess.run([node_exe, "--check", str(script_file)], capture_output=True)
            if proc.returncode != 0:
                err_msg = proc.stderr.decode("utf-8", errors="replace").strip()
                errors.append(f"[SYNTAX ERROR] gab/web/{script_name}:\n{err_msg}")

    return len(errors) == 0, errors


def _get_git_diff_added_lines(file_rel: str) -> List[str]:
    """获取指定文件在工作区与暂存区中的所有新增行"""
    added: List[str] = []
    for args in (["git", "diff", "-U0", "--", file_rel], ["git", "diff", "--cached", "-U0", "--", file_rel]):
        proc = subprocess.run(args, cwd=str(ROOT_DIR), capture_output=True)
        if proc.returncode != 0:
            continue
        for line in proc.stdout.decode("utf-8", errors="replace").splitlines():
            if line.startswith("+") and not line.startswith("+++"):
                added.append(line[1:])
    return added


def _get_changed_web_files() -> List[str]:
    """获取当前 git 变更的前端文件相对路径列表"""
    changed = set()
    for args in (
        ["git", "diff", "--name-only", "--", "gab/web"],
        ["git", "diff", "--cached", "--name-only", "--", "gab/web"],
        ["git", "ls-files", "--others", "--exclude-standard", "--", "gab/web"],
    ):
        proc = subprocess.run(args, cwd=str(ROOT_DIR), capture_output=True)
        if proc.returncode == 0:
            for line in proc.stdout.decode("utf-8", errors="replace").splitlines():
                s = line.strip()
                if s:
                    changed.add(s)
    return sorted(changed)


def _scan_lines_for_violations(rel: str, lines: List[str], errors: List[str]) -> None:
    is_html_or_js = rel.endswith((".html", ".js"))
    is_css_not_tokens = rel.endswith(".css") and not rel.endswith("tokens.css")

    for line in lines:
        if is_html_or_js:
            for m in STATIC_STYLE_RE.finditer(line):
                style_val = m.group(1) if m.group(1) is not None else (m.group(2) or "")
                if "${" not in style_val:
                    errors.append(
                        f'[INLINE STYLE] {rel} 存在静态内联样式 style="{style_val}"，请收敛至 CSS 类'
                    )
        if is_html_or_js or is_css_not_tokens:
            for m in FONT_FAMILY_RE.finditer(line):
                ff_val = m.group(1).strip()
                if not (ff_val.startswith("var(--font-") or ff_val.lower() == "inherit"):
                    errors.append(
                        f"[RAW FONT] {rel} 存在裸字体定义 font-family: {ff_val}，请改用 var(--font-sans) 或 var(--font-mono)"
                    )


def check_diff_rules() -> Tuple[List[str], List[str]]:
    """检查增量前端改动是否违反 AGENTS.md 规范，返回 (errors, warnings)"""
    errors: List[str] = []
    warnings: List[str] = []

    changed = _get_changed_web_files()
    if not changed:
        return errors, warnings

    pc_asset_touched = False
    index_touched = False
    mobile_asset_touched = False
    mobile_manifest_touched = False

    for rel in changed:
        if _is_generated_dist(rel):
            continue
        if rel.endswith("/app.js") or rel == "gab/web/app.js":
            errors.append(f"[FORBIDDEN] 禁止修改或引入已废弃的旧文件: {rel}")
            continue

        if rel in ("gab/web/styles.css", "gab/web/tokens.css") or rel.startswith(("gab/web/js/", "gab/web/css/")):
            pc_asset_touched = True
        if rel == "gab/web/index.html":
            index_touched = True
        if rel in (
            "gab/web/tokens.css",
            "gab/web/mobile.css",
            "gab/web/mobile_panels.css",
            "gab/web/mobile.js",
            "gab/web/mobile_views.js",
            "gab/web/mobile_panels.js",
        ):
            mobile_asset_touched = True
        if rel in ("gab/web/mobile.html", "gab/web/sw.js"):
            mobile_manifest_touched = True

        full_path = ROOT_DIR / rel
        if not full_path.is_file():
            continue

        added_lines = _get_git_diff_added_lines(rel)
        if not added_lines:
            proc = subprocess.run(
                ["git", "ls-files", "--error-unmatch", "--", rel],
                cwd=str(ROOT_DIR),
                capture_output=True,
            )
            if proc.returncode != 0:
                added_lines = full_path.read_text(encoding="utf-8", errors="replace").splitlines()

        _scan_lines_for_violations(rel, added_lines, errors)

    if pc_asset_touched and not index_touched:
        warnings.append("[CACHE BUST] 修改了 styles.css / css/ / tokens.css / js/，请同步更新 gab/web/index.html 的 ?v= 参数")
    if mobile_asset_touched and not mobile_manifest_touched:
        warnings.append("[CACHE BUST] 修改了移动端资源或 tokens.css，请同步更新 gab/web/mobile.html 的 ?v= 与 sw.js CACHE_NAME")

    return errors, warnings


def check_strict_all() -> List[str]:
    """全量扫描 gab/web/ 全部 HTML/JS/CSS 文件"""
    errors: List[str] = []
    targets: List[Path] = []
    for ext in ("*.html", "*.js", "*.css"):
        targets.extend(sorted(WEB_DIR.rglob(ext)))

    for full_path in targets:
        rel = full_path.relative_to(ROOT_DIR).as_posix()
        if _is_generated_dist(rel):
            continue
        if rel.endswith("/sw.js"):
            continue
        if rel == "gab/web/app.js":
            errors.append(f"[FORBIDDEN] 存在已废弃的旧文件: {rel}")
            continue
        lines = full_path.read_text(encoding="utf-8", errors="replace").splitlines()
        _scan_lines_for_violations(rel, lines, errors)
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description="GAB 前端规范与语法守卫")
    parser.add_argument("--all-js", action="store_true", help="仅校验全部 JS 语法")
    parser.add_argument("--strict", action="store_true", help="全量扫描所有前端文件（阻断任何存量内联样式与裸字体）")
    args = parser.parse_args()

    ok_js, js_msgs = check_js_syntax(strict=args.strict)
    for msg in js_msgs:
        print(msg)

    if args.all_js and not args.strict:
        if ok_js:
            print("[OK] 前端 JS / ES Module 语法校验通过")
        return 0 if ok_js else 1

    if args.strict:
        errors = check_strict_all()
        for e in errors:
            print(e)
        if ok_js and not errors:
            print("[OK] 前端全量严格规范与语法检查全部通过")
            return 0
        print(f"[FAIL] 前端严格检查发现 {len(errors)} 项规范违规")
        return 1

    errors, warnings = check_diff_rules()
    for w in warnings:
        print(w)
    for e in errors:
        print(e)

    if ok_js and not errors:
        print("[OK] 前端规范与语法检查全部通过")
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
