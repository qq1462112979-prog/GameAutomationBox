# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 独立适配器仓库 (GameAutomationBox-Adapters) 打包导出脚本

用途：
将适配器 YAML 目录（默认 tests/fixtures/adapters）组装为一个开箱即可 `git init && git push` 的
独立静态仓库目录（默认 dist/GameAutomationBox-Adapters/），包含：
- adapters/*.yml
- index.json（经 AdapterSpec 校验 + SHA256 生成）
- scripts/build_index.py（独立仓自包含校验与索引生成脚本）
- .github/workflows/validate-and-publish.yml（PR 校验 + push main 自动重建 index.json）
- README.md
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path
from typing import List

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from gab.services.adapter_catalog import build_adapter_catalog_index

STANDALONE_BUILD_INDEX_PY = '''# -*- coding: utf-8 -*-
"""GameAutomationBox-Adapters 静态索引构建与基础契约校验脚本"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

import yaml

SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    adapters_dir = repo_root / "adapters"
    if not adapters_dir.is_dir():
        raise SystemExit(f"adapters 目录不存在: {adapters_dir}")

    entries: List[Dict[str, Any]] = []
    seen_ids: Dict[str, str] = {}
    for yml_path in sorted(adapters_dir.glob("*.yml"), key=lambda p: p.name.lower()):
        raw = yml_path.read_text(encoding="utf-8")
        doc = yaml.safe_load(raw)
        if not isinstance(doc, dict):
            raise SystemExit(f"{yml_path.name}: YAML 顶层必须是字典")
        aid = str(doc.get("adapter_id") or "").strip()
        if not aid or aid == "generic" or not SAFE_ID_RE.fullmatch(aid):
            raise SystemExit(f"{yml_path.name}: 非法 adapter_id '{aid}'")
        if aid in seen_ids:
            raise SystemExit(f"{yml_path.name}: 重复 adapter_id '{aid}' (已在 {seen_ids[aid]})")
        seen_ids[aid] = yml_path.name

        versioning = doc.get("versioning") or {}
        runtime = doc.get("runtime") or {}
        github_repo = str(versioning.get("github_repo") or "").strip()
        sha256_hex = hashlib.sha256(raw.encode("utf-8")).hexdigest().lower()
        entries.append({
            "adapter_id": aid,
            "name": str(doc.get("name") or aid),
            "version": str(doc.get("version") or "1.0.0"),
            "author": str(doc.get("author") or "GAB"),
            "description": str(doc.get("description") or ""),
            "min_gab_version": str(doc.get("min_gab_version") or ""),
            "tags": [str(t) for t in (doc.get("tags") or []) if str(t).strip()],
            "github_repo": github_repo,
            "update_method": str(versioning.get("update_method") or "github_release"),
            "installable": bool(versioning.get("installable") and github_repo),
            "default_install_folder": str(versioning.get("default_install_folder") or ""),
            "install_notes": str(versioning.get("install_notes") or ""),
            "execution_mode": str(runtime.get("execution_mode") or "cli"),
            "takeover_mode": str(runtime.get("takeover_mode") or "auto"),
            "path": f"adapters/{yml_path.name}",
            "sha256": sha256_hex,
        })

    entries.sort(key=lambda item: (item["adapter_id"].lower(), item["name"].lower()))
    index_data = {
        "catalog_version": 1,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "adapters": entries,
    }
    out_path = repo_root / "index.json"
    out_path.write_text(json.dumps(index_data, ensure_ascii=False, indent=2) + "\\n", encoding="utf-8")
    print(f"[OK] Generated {out_path} with {len(entries)} adapters")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
'''

WORKFLOW_YML = '''name: Validate and Build Adapter Catalog

on:
  pull_request:
    paths:
      - "adapters/**"
      - "scripts/build_index.py"
  push:
    branches:
      - main
    paths:
      - "adapters/**"
      - "scripts/build_index.py"

permissions:
  contents: write

jobs:
  validate-and-build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
      - run: pip install pyyaml
      - run: python scripts/build_index.py
      - name: Commit updated index.json on main
        if: github.event_name == 'push' && github.ref == 'refs/heads/main'
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git add index.json
          if ! git diff --cached --quiet; then
            git commit -m "chore: rebuild adapter catalog index.json"
            git push
          fi
'''

README_MD = '''# GameAutomationBox-Adapters

Official declarative script adapter catalog for [GameAutomationBox (GAB)](https://github.com/qq1462112979-prog/GameAutomationBox).

## Layout

- `adapters/*.yml`: Declarative YAML adapters following GAB `ADAPTER_SPEC.md`.
- `index.json`: Auto-generated static catalog index with `sha256` checksums (consumed directly by GAB via raw/CDN without GitHub REST API rate limits).
- `scripts/build_index.py`: Validates adapter specs and rebuilds `index.json`.

## Adding or Updating an Adapter

1. Add or edit `adapters/<adapter_id>.yml`.
2. Run `python scripts/build_index.py` to validate and regenerate `index.json`.
3. Open a Pull Request; CI verifies YAML syntax, unique `adapter_id`, and checksum integrity.
'''


def export_adapters_repo(source_dir: Path, output_dir: Path) -> Path:
    if not source_dir.is_dir():
        raise ValueError(f"源适配器目录不存在: {source_dir}")
    adapters_out = output_dir / "adapters"
    scripts_out = output_dir / "scripts"
    workflows_out = output_dir / ".github" / "workflows"
    adapters_out.mkdir(parents=True, exist_ok=True)
    scripts_out.mkdir(parents=True, exist_ok=True)
    workflows_out.mkdir(parents=True, exist_ok=True)

    for existing in adapters_out.glob("*.yml"):
        existing.unlink()
    for yml in sorted(source_dir.glob("*.yml")):
        if yml.name.lower() == "template_adapter.yml":
            continue
        shutil.copy2(yml, adapters_out / yml.name)

    index_data = build_adapter_catalog_index(adapters_out, path_prefix="adapters")
    (output_dir / "index.json").write_text(
        json.dumps(index_data, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    (scripts_out / "build_index.py").write_text(STANDALONE_BUILD_INDEX_PY, encoding="utf-8")
    (workflows_out / "validate-and-publish.yml").write_text(WORKFLOW_YML, encoding="utf-8")
    (output_dir / "README.md").write_text(README_MD, encoding="utf-8")
    return output_dir


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="导出独立的 GameAutomationBox-Adapters 仓库目录")
    parser.add_argument(
        "--source-dir",
        default=str(REPO_ROOT / "tests" / "fixtures" / "adapters"),
        help="源适配器 YAML 目录",
    )
    parser.add_argument(
        "--output-dir",
        default=str(REPO_ROOT / "dist" / "GameAutomationBox-Adapters"),
        help="导出的独立仓库目录",
    )
    args = parser.parse_args(argv)
    out = export_adapters_repo(Path(args.source_dir).resolve(), Path(args.output_dir).resolve())
    print(f"[OK] 独立适配器仓库已导出至: {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
