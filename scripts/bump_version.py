# -*- coding: utf-8 -*-
"""
统一版本号同步脚本 (Single Command Version Bump)
将 package.json、pyproject.toml、src-tauri/Cargo.toml、src-tauri/tauri.conf.json 与 gab/web/index.html
五处版本号同步更新为指定 SemVer（可选自动 commit 与打附注 tag）。
"""

import argparse
import re
import subprocess
import sys
from pathlib import Path
from typing import Tuple

BASE_DIR = Path(__file__).resolve().parent.parent
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+$")


def normalize_version(raw: str) -> str:
    """校验并规范化三位语义化版本号（去除可选前导 v）。"""
    ver = raw.strip().lstrip("vV")
    if not SEMVER_RE.match(ver):
        raise ValueError(f"版本号格式无效: '{raw}'，请使用三位语义化版本（如 0.2.1 或 v0.2.1）。")
    return ver


def replace_once(text: str, pattern: str, replacement: str, label: str) -> Tuple[str, bool]:
    """精确替换首个匹配项；未匹配时抛出清晰错误。"""
    new_text, count = re.subn(pattern, replacement, text, count=1, flags=re.MULTILINE)
    if count == 0:
        raise RuntimeError(f"未能在 {label} 中匹配到版本号字段，请检查文件结构是否变更。")
    return new_text, new_text != text


def update_version_files(version: str, dry_run: bool = False) -> list[Path]:
    """同步更新 5 处版本号文件，返回发生实际变更的路径列表。"""
    targets = [
        (
            BASE_DIR / "package.json",
            r'("version"\s*:\s*")[^"]+(")',
            rf"\g<1>{version}\g<2>",
            "package.json",
        ),
        (
            BASE_DIR / "pyproject.toml",
            r'^(version\s*=\s*")[^"]+(")',
            rf"\g<1>{version}\g<2>",
            "pyproject.toml",
        ),
        (
            BASE_DIR / "src-tauri" / "Cargo.toml",
            r'^(version\s*=\s*")[^"]+(")',
            rf"\g<1>{version}\g<2>",
            "src-tauri/Cargo.toml",
        ),
        (
            BASE_DIR / "src-tauri" / "tauri.conf.json",
            r'("version"\s*:\s*")[^"]+(")',
            rf"\g<1>{version}\g<2>",
            "src-tauri/tauri.conf.json",
        ),
        (
            BASE_DIR / "gab" / "web" / "index.html",
            r'(<span class="badge-version">)[^<]+(</span>)',
            rf"\g<1>v{version}\g<2>",
            "gab/web/index.html",
        ),
    ]

    changed_files: list[Path] = []
    for path, pattern, repl, label in targets:
        if not path.exists():
            raise FileNotFoundError(f"找不到目标文件: {path}")
        original = path.read_text(encoding="utf-8")
        updated, changed = replace_once(original, pattern, repl, label)
        if changed:
            changed_files.append(path)
            if not dry_run:
                with path.open("w", encoding="utf-8", newline="\n") as f:
                    f.write(updated)
            print(f"[{'预览' if dry_run else '已更新'}] {label} -> {version}")
        else:
            print(f"[无变化] {label} 已是 {version}")

    return changed_files


def run_git(args: list[str]) -> subprocess.CompletedProcess:
    """执行 git 子命令，失败时抛出带中文提示的异常。"""
    res = subprocess.run(["git", *args], cwd=BASE_DIR, capture_output=True, text=True, encoding="utf-8")
    if res.returncode != 0:
        err = (res.stderr or res.stdout or "").strip()
        raise RuntimeError(f"git {' '.join(args)} 执行失败: {err}")
    return res


def main() -> int:
    parser = argparse.ArgumentParser(description="同步更新 GAB 五处版本号并可选执行 commit / tag")
    parser.add_argument("version", help="目标语义化版本号，例如 0.2.1 或 v0.2.1")
    parser.add_argument("--dry-run", action="store_true", help="仅预览变更，不写入文件或执行 git 操作")
    parser.add_argument("--commit", action="store_true", help="更新后自动 git add 并 commit")
    parser.add_argument("--tag", action="store_true", help="创建附注标签 v<version>（建议配合 --commit 使用）")
    args = parser.parse_args()

    try:
        version = normalize_version(args.version)
        tag_name = f"v{version}"

        if args.tag and not args.dry_run:
            existing = run_git(["tag", "-l", tag_name]).stdout.strip()
            if existing == tag_name:
                raise RuntimeError(f"Git 标签 {tag_name} 已存在，请更换版本号或先处理旧标签。")

        changed = update_version_files(version, dry_run=args.dry_run)

        if args.dry_run:
            if args.commit:
                print(f"[预览] 将执行 git commit -m \"发布 {tag_name}\"")
            if args.tag:
                print(f"[预览] 将创建附注标签 {tag_name}")
            return 0

        if args.commit:
            files_to_stage = [str(p.relative_to(BASE_DIR)) for p in changed]
            changelog = BASE_DIR / "CHANGELOG.md"
            if changelog.exists():
                status = run_git(["status", "--porcelain", "CHANGELOG.md"]).stdout.strip()
                if status:
                    files_to_stage.append("CHANGELOG.md")
            if files_to_stage:
                run_git(["add", *files_to_stage])
                run_git(["commit", "-m", f"发布 {tag_name}"])
                print(f"[已提交] 发布 {tag_name}")
            else:
                print("[跳过提交] 没有待提交的版本变更。")

        if args.tag:
            run_git(["tag", "-a", tag_name, "-m", f"GameAutomationBox {tag_name}"])
            print(f"[已打标签] {tag_name}")

        return 0
    except Exception as exc:
        print(f"[错误] {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

