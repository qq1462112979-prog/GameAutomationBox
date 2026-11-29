# -*- coding: utf-8 -*-
"""
GAB E2E 专用隔离后端启动脚本。
在导入核心配置前将应用基准目录重定向至临时目录，并屏蔽系统计划任务/启动项/托盘等宿主副作用。
"""

import argparse
import os
import sys
from pathlib import Path
from typing import Any, Callable, cast

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


def _patch_base_dir(data_root: Path) -> None:
    """在加载 config_manager 前覆盖 win_utils.get_app_base_dir，确保配置与日志完全隔离。"""
    import gab.core.win_utils as win_utils

    win_utils_any = cast(Any, win_utils)
    win_utils_any.get_app_base_dir = lambda: data_root


def _noop(*_args: Any, **_kwargs: Any) -> None:
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description="启动隔离态 GAB E2E 测试服务")
    parser.add_argument("--host", default="127.0.0.1", help="监听主机")
    parser.add_argument("--port", type=int, required=True, help="监听端口")
    parser.add_argument("--data-root", required=True, help="隔离数据根目录")
    args = parser.parse_args()

    data_root = Path(args.data_root).resolve()
    data_root.mkdir(parents=True, exist_ok=True)
    os.environ["GAB_DISABLE_STARTUP_TASKS"] = "1"
    _patch_base_dir(data_root)

    import uvicorn
    from gab.api.server import app
    from gab.core.config import config_manager
    from gab.services.tray_service import tray_service
    from gab.services.windows_scheduler import windows_scheduler_service

    config_manager.config.host = args.host
    config_manager.config.port = args.port

    # 屏蔽计划任务与系统托盘等宿主机副作用
    win_sched_any = cast(Any, windows_scheduler_service)
    win_sched_any.sync_all_configured_schedules = cast(Callable[..., Any], _noop)
    win_sched_any.sync_schedule = cast(Callable[..., Any], _noop)
    win_sched_any.remove_schedule = cast(Callable[..., Any], _noop)

    tray_any = cast(Any, tray_service)
    tray_any.start = cast(Callable[..., Any], _noop)
    tray_any.stop = cast(Callable[..., Any], _noop)

    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

