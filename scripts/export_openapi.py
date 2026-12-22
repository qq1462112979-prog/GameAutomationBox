# -*- coding: utf-8 -*-
"""
离线导出 GAB FastAPI OpenAPI 规范到前端源码目录。
用法: py scripts/export_openapi.py [--output path/to/openapi.json]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

DEFAULT_OUTPUT = REPO_ROOT / "frontend" / "src" / "api" / "openapi.json"


def export_openapi(output_path: Path) -> int:
    from gab.api.server import app

    schema: dict[str, Any] = app.openapi()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(schema, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    output_path.write_text(payload, encoding="utf-8")
    paths = schema.get("paths")
    return len(paths) if isinstance(paths, dict) else 0


def main() -> int:
    parser = argparse.ArgumentParser(description="导出 GAB OpenAPI 规范 (offline export)")
    parser.add_argument(
        "--output",
        default=str(DEFAULT_OUTPUT),
        help="输出 JSON 路径 (默认: frontend/src/api/openapi.json)",
    )
    args = parser.parse_args()
    output_path = Path(args.output).resolve()
    route_count = export_openapi(output_path)
    print(f"OpenAPI 导出完成 / exported {route_count} route(s) -> {output_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
