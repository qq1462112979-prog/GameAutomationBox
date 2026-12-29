# -*- coding: utf-8 -*-
"""测试套件启动隔离：在导入任何 gab 模块前将 GAB_DATA_DIR 重定向到临时目录，
防止单测写入真实工作区 data/gab_config.json、data/history/remote_inbox.json 与 data/logs/。
"""

import atexit
import os
import shutil
import tempfile

if not os.environ.get("GAB_DATA_DIR"):
    _TEST_DATA_DIR = tempfile.mkdtemp(prefix="gab_test_data_")
    os.environ["GAB_DATA_DIR"] = _TEST_DATA_DIR

    def _cleanup_test_data_dir(path: str = _TEST_DATA_DIR) -> None:
        shutil.rmtree(path, ignore_errors=True)

    atexit.register(_cleanup_test_data_dir)
