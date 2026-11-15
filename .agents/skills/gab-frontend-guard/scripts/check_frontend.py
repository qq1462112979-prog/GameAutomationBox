# -*- coding: utf-8 -*-
"""
GAB 前端规范与增量守卫检查脚本 (Frontend Guard)
职责：
1. 对 gab/web/js/ (排除已废弃 app.js) 执行 ES Module 语法校验
2. 基于 git diff 检查增量修改是否违反 AGENTS.md 第 2 节规范：
   - 禁止在 .html / .js 中新增静态内联 style="..." (含动态插值 ${...} 的除外)
   - 禁止新增裸 font-family (应使用 var(--font-sans) / var(--font-mono) / inherit)
   - 修改 styles.css / tokens.css / js/ 时提醒同步更新 index.html 的 ?v= 缓存参数
"""

import argparse
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import List, Tuple

ROOT_DIR = Path(__file__).resolve().parents[4]
WEB_DIR = ROOT_DIR / "gab" / "web"


def check_js_syntax() -> Tuple[bool, List[str]]:
    """使用 Node.js 对 gab/web/js/ 下的所有原生 ES Module 进行语法校验"""
    node_exe = shutil.which("node")
    if not node_exe:
        return True, ["[SKIP] 未检测到 node，跳过 ES Module 语法校验"]

    errors: List[str] = []
    js_dir = WEB_DIR / "js"
    for js_file in sorted(js_dir.rglob("*.js")):
        content = js_file.read_text(encoding="utf-8")
        proc = subprocess.run(
            [node_exe, "--input-type=module", "--check"],
            input=content.encode("utf-8"),
            capture_output=True,
        )
        if proc.returncode != 0:
            err_msg = proc.stderr.decode("utf-8", errors="replace").strip()
            errors.append(f"[SYNTAX ERROR] {js_file.relative_to(ROOT_DIR)}:\n{err_msg}")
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


def check_diff_rules() -> Tuple[List[str], List[str]]:
    """检查增量前端改动是否违反 AGENTS.md 规范，返回 (errors, warnings)"""
    errors: List[str] = []
    warnings: List[str] = []

    changed = _get_changed_web_files()
    if not changed:
        return errors, warnings

    static_style_re = re.compile(r'\bstyle\s*=\s*"([^"]*)"')
    font_family_re = re.compile(r"font-family\s*:\s*([^;\"']+)", re.IGNORECASE)

    pc_asset_touched = False
    index_touched = False

    for rel in changed:
        if rel.endswith("/app.js") or rel == "gab/web/app.js":
            errors.append(f"[FORBIDDEN] 禁止修改已废弃的旧文件: {rel}")
            continue

        if rel in ("gab/web/styles.css", "gab/web/tokens.css") or rel.startswith("gab/web/js/"):
            pc_asset_touched = True
        if rel == "gab/web/index.html":
            index_touched = True

        full_path = ROOT_DIR / rel
        if not full_path.is_file():
            continue

        # 未跟踪新文件则扫描全部行，已跟踪文件仅扫描新增行
        added_lines = _get_git_diff_added_lines(rel)
        if not added_lines:
            proc = subprocess.run(
                ["git", "ls-files", "--error-unmatch", "--", rel],
                cwd=str(ROOT_DIR),
                capture_output=True,
            )
            if proc.returncode != 0:
                added_lines = full_path.read_text(encoding="utf-8", errors="replace").splitlines()

        is_html_or_js = rel.endswith((".html", ".js"))
        is_css_not_tokens = rel.endswith(".css") and not rel.endswith("tokens.css")

        for line in added_lines:
            if is_html_or_js:
                for m in static_style_re.finditer(line):
                    style_val = m.group(1)
                    if "${" not in style_val:
                        errors.append(
                            f"[INLINE STYLE] {rel} 新增静态内联样式 style=\"{style_val}\"，请收敛至 styles.css"
                        )
            if is_html_or_js or is_css_not_tokens:
                for m in font_family_re.finditer(line):
                    ff_val = m.group(1).strip()
                    if not (ff_val.startswith("var(--font-") or ff_val.lower() == "inherit"):
                        errors.append(
                            f"[RAW FONT] {rel} 新增裸字体定义 font-family: {ff_val}，请改用 var(--font-sans) 或 var(--font-mono)"
                        )

    if pc_asset_touched and not index_touched:
        warnings.append("[CACHE BUST] 修改了 styles.css / tokens.css / js/，请记得同步更新 gab/web/index.html 的 ?v= 参数")

    return errors, warnings


def main() -> int:
    parser = argparse.ArgumentParser(description="GAB 前端规范与语法守卫")
    parser.add_argument("--all-js", action="store_true", help="仅校验全部 ES Module 语法")
    args = parser.parse_args()

    ok_js, js_msgs = check_js_syntax()
    for msg in js_msgs:
        print(msg)

    if args.all_js:
        if ok_js:
            print("[OK] 前端 ES Module 语法校验通过")
        return 0 if ok_js else 1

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

