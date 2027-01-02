# -*- coding: utf-8 -*-
"""测试辅助：将已迁出主仓的 4 个示例适配器加载为测试期目录层夹具，供回归单测使用"""

from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path
from typing import Generator

from gab.adapters.registry import adapter_registry

FIXTURE_ADAPTERS_DIR = Path(__file__).resolve().parent / "fixtures" / "adapters"


@contextmanager
def use_sample_adapters_in_registry() -> Generator[None, None, None]:
    """临时将 tests/fixtures/adapters 挂载为全局 adapter_registry 的目录层并 reload，退出时无损还原"""
    orig_catalog_dir = adapter_registry.catalog_specs_dir
    try:
        adapter_registry.catalog_specs_dir = FIXTURE_ADAPTERS_DIR
        adapter_registry.reload()
        yield
    finally:
        adapter_registry.catalog_specs_dir = orig_catalog_dir
        adapter_registry.reload()
