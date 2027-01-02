# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 适配器目录索引构建与校验脚本

用途：
1. 扫描指定目录（如独立仓库 GameAutomationBox-Adapters/adapters/*.yml）中的全部声明式适配器；
2. 使用 GAB 权威 AdapterSpec 模型执行严格契约校验与文件名唯一性校验；
3. 计算每个适配器的 SHA256 摘要，生成确定性静态索引文件 index.json，供 GitHub Actions / CDN 静态分发。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import List

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from gab.services.adapter_catalog import build_adapter_catalog_index


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验适配器 YAML 并生成静态目录索引 index.json")
    parser.add_argument("--adapters-dir", required=True, help="包含适配器 *.yml 文件的目录路径")
    parser.add_argument("--output", default="", help="输出 index.json 路径（留空则仅执行校验）")
    parser.add_argument("--path-prefix", default="adapters", help="写入 index.json 的相对路径前缀")
    args = parser.parse_args(argv)

    index_data = build_adapter_catalog_index(
        Path(args.adapters_dir).resolve(),
        path_prefix=args.path_prefix,
    )
    print(f"[OK] 校验通过，共收录 {len(index_data['adapters'])} 个适配器")

    if args.output:
        out_path = Path(args.output).resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(index_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"[OK] 已生成索引文件: {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
