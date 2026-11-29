# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 统一适配器注册与解析中心 (Adapter Registry)

单一事实源 (Single Source of Truth)：
1. 自动注册内置基准 GenericScriptAdapter ('generic')
2. 扫描加载 gab/adapters/specs/*.yml 声明式扩展适配器
3. 同时服务于：
   - 前端卡片「适配器」下拉选项
   - 适配器中心查看、创建、编辑、校验与目录测试
   - ToolInspector 目录与 CLI 探测
   - RunnerService 运行期日志观测与语义规则
   - UpdaterService 本地版本探测
"""

import glob
import os
import re
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml

from gab.core.win_utils import get_app_base_dir, get_resource_root
from gab.adapters.base import (
    AdapterSpec,
    BaseAdapter,
    GenericScriptAdapter,
    YamlDeclarativeAdapter,
)
from gab.adapters.draft_builder import build_adapter_draft as _build_adapter_draft
from gab.adapters.draft_builder import normalize_adapter_id

SPECS_DIR = get_resource_root() / "gab" / "adapters" / "specs"
USER_SPECS_DIR = get_app_base_dir() / "data" / "adapters"
TEMPLATE_FILENAME = "template_adapter.yml"
_SAFE_ADAPTER_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")


class AdapterRegistry:
    """统一脚本适配器注册表与生命周期管理器（支持内置 specs + data/adapters 用户覆盖层）"""

    def __init__(self, specs_dir: Optional[Path] = None, user_specs_dir: Optional[Path] = None):
        self._lock = threading.RLock()
        self.specs_dir = specs_dir or SPECS_DIR
        self.user_specs_dir: Optional[Path] = (
            user_specs_dir if user_specs_dir is not None else (USER_SPECS_DIR if specs_dir is None else None)
        )
        self.specs_dir.mkdir(parents=True, exist_ok=True)
        if self.user_specs_dir is not None:
            self.user_specs_dir.mkdir(parents=True, exist_ok=True)
        self._adapters: Dict[str, BaseAdapter] = {}
        self.reload()

    @property
    def _writable_specs_dir(self) -> Path:
        return self.user_specs_dir if self.user_specs_dir is not None else self.specs_dir

    def _load_specs_from_dir(self, target_dir: Path, new_adapters: Dict[str, BaseAdapter]) -> None:
        if not target_dir.exists():
            return
        pattern_files = sorted(
            glob.glob(str(target_dir / "*.yml")) + glob.glob(str(target_dir / "*.yaml"))
        )
        for fpath in pattern_files:
            if os.path.basename(fpath).lower() == TEMPLATE_FILENAME:
                continue
            try:
                with open(fpath, "r", encoding="utf-8") as f:
                    content = f.read()
                parsed = yaml.safe_load(content)
                if not isinstance(parsed, dict) or not parsed.get("adapter_id"):
                    continue
                aid = str(parsed["adapter_id"]).strip()
                if aid == "generic":
                    continue
                spec = AdapterSpec(**parsed)
                new_adapters[aid] = YamlDeclarativeAdapter(
                    spec=spec,
                    raw_yaml=content,
                    file_path=fpath,
                )
            except Exception as e:
                print(f"[AdapterRegistry] 加载适配器失败 {fpath}: {e}")

    def reload(self):
        """先加载内置 specs/*.yml，再加载 data/adapters/*.yml 覆盖层（原子替换）"""
        new_adapters: Dict[str, BaseAdapter] = {}
        generic = GenericScriptAdapter()
        new_adapters[generic.adapter_id] = generic

        self._load_specs_from_dir(self.specs_dir, new_adapters)
        if self.user_specs_dir is not None:
            self._load_specs_from_dir(self.user_specs_dir, new_adapters)

        with self._lock:
            self._adapters = new_adapters

    def list_adapters(self) -> List[Dict[str, Any]]:
        """返回全部已注册适配器摘要（内置 generic 排在首位）"""
        with self._lock:
            items = list(self._adapters.values())
        items.sort(key=lambda a: (0 if a.adapter_id == "generic" else 1, a.name))
        return [a.get_summary() for a in items]

    def get_adapter(self, adapter_id: Optional[str]) -> BaseAdapter:
        """获取指定适配器实例；若未找到或为空，自动安全回退到内置 generic 适配器"""
        aid = (adapter_id or "generic").strip()
        with self._lock:
            if aid in self._adapters:
                return self._adapters[aid]
            return self._adapters["generic"]

    def get_adapter_exact(self, adapter_id: str) -> Optional[BaseAdapter]:
        """精确查找适配器，不回退"""
        with self._lock:
            return self._adapters.get(adapter_id)

    def resolve_tool_execution_mode(self, tool: Any) -> str:
        """基于适配器与单卡上下文计算工具的有效执行模式（后端单一事实源）"""
        adapter_id = tool.get("adapter_id") if isinstance(tool, dict) else getattr(tool, "adapter_id", "generic")
        return self.get_adapter(adapter_id).get_execution_mode(tool)

    def get_adapter_detail(self, adapter_id: str) -> Optional[Dict[str, Any]]:
        ad = self.get_adapter_exact(adapter_id)
        return ad.get_detail() if ad else None

    def match_best_adapter(self, root_dir: str) -> BaseAdapter:
        """
        根据目录特征自动挑选最匹配的适配器。
        只有明确命中扩展适配器 signature_files 或 candidate 时才选用；否则统一返回 generic。
        """
        best_adapter: BaseAdapter = self._adapters["generic"]
        best_score = 0

        for aid, ad in self._adapters.items():
            if aid == "generic":
                continue
            res = ad.match_directory(root_dir)
            if res.get("matched") and res.get("score", 0) > best_score:
                best_score = res["score"]
                best_adapter = ad

        return best_adapter

    def save_adapter_yaml(self, adapter_id: str, raw_yaml: str) -> Dict[str, Any]:
        """保存用户编辑的 YAML 适配器并通过 AdapterSpec 严格校验"""
        clean_aid = (adapter_id or "").strip()
        if clean_aid == "generic":
            return {"success": False, "error": "内置基准适配器 (generic) 受保护，不可直接修改，请新建自定义适配器。"}
        if not _SAFE_ADAPTER_ID_RE.match(clean_aid):
            return {"success": False, "error": "adapter_id 非法，仅允许字母、数字、下划线与连字符"}

        try:
            parsed = yaml.safe_load(raw_yaml)
            if not isinstance(parsed, dict):
                return {"success": False, "error": "YAML 解析结果必须是键值对字典"}
            if "adapter_id" not in parsed:
                parsed["adapter_id"] = clean_aid
            if str(parsed["adapter_id"]).strip() != clean_aid:
                return {
                    "success": False,
                    "error": f"YAML 内部 adapter_id ({parsed['adapter_id']}) 与目标 ({clean_aid}) 不一致"
                }

            spec = AdapterSpec(**parsed)
            safe_slug = spec.adapter_id.replace("adapter_", "")
            specs_root = self._writable_specs_dir.resolve()
            fpath = (specs_root / f"{safe_slug}.yml").resolve()
            if fpath.parent != specs_root:
                return {"success": False, "error": "适配器目标路径越界"}
            with open(fpath, "w", encoding="utf-8") as f:
                f.write(raw_yaml)

            self.reload()
            return {
                "success": True,
                "message": f"适配器 [{spec.name}] 已保存并即时生效",
                "adapter": self.get_adapter_detail(spec.adapter_id),
            }
        except Exception as e:
            return {"success": False, "error": f"YAML 语法或契约校验失败: {e}"}

    def build_adapter_draft(
        self,
        adapter_id: str,
        name: str = "",
        description: str = "",
        root_dir: str = "",
    ) -> Dict[str, Any]:
        """生成适配器预填草稿（不写入磁盘，等待人工确认后再 save_adapter_yaml 入库）"""
        with self._lock:
            existing = dict(self._adapters)
        return _build_adapter_draft(
            adapter_id=adapter_id,
            name=name,
            description=description,
            root_dir=root_dir,
            existing_adapters=existing,
            template_path=self.specs_dir / TEMPLATE_FILENAME,
        )

    def create_adapter(self, adapter_id: str, name: str, description: str = "") -> Dict[str, Any]:
        """基于标准模板创建新的声明式适配器"""
        clean_id = normalize_adapter_id(adapter_id)
        if not clean_id or not _SAFE_ADAPTER_ID_RE.match(clean_id):
            return {"success": False, "error": "适配器 ID 不能为空且必须以字母或数字开头"}
        if clean_id == "generic":
            return {"success": False, "error": "generic 为系统保留 ID"}

        if clean_id in self._adapters:
            return {"success": False, "error": f"适配器 ID [{clean_id}] 已存在"}

        template_file = self.specs_dir / TEMPLATE_FILENAME
        parsed_tmpl: Optional[Dict[str, Any]] = None
        if template_file.exists():
            try:
                loaded = yaml.safe_load(template_file.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    parsed_tmpl = loaded
            except Exception:
                parsed_tmpl = None

        clean_name = (name or "").strip() or clean_id
        clean_desc = (description or "").strip()
        if parsed_tmpl is not None:
            parsed_tmpl["adapter_id"] = clean_id
            parsed_tmpl["name"] = clean_name
            if clean_desc:
                parsed_tmpl["description"] = clean_desc
            spec = AdapterSpec(**parsed_tmpl)
            content = yaml.safe_dump(parsed_tmpl, allow_unicode=True, sort_keys=False)
        else:
            spec = AdapterSpec(adapter_id=clean_id, name=clean_name, description=clean_desc)
            content = yaml.safe_dump(spec.model_dump(), allow_unicode=True, sort_keys=False)

        safe_slug = clean_id.replace("adapter_", "")
        specs_root = self._writable_specs_dir.resolve()
        fpath = (specs_root / f"{safe_slug}.yml").resolve()
        if fpath.parent != specs_root:
            return {"success": False, "error": "适配器目标路径越界"}
        with open(fpath, "w", encoding="utf-8") as f:
            f.write(content)

        self.reload()
        return {
            "success": True,
            "message": f"新建适配器 [{name}] 成功",
            "adapter_id": clean_id,
        }

    def delete_adapter(self, adapter_id: str) -> Dict[str, Any]:
        """删除自定义 YAML 适配器（内置 generic 与打包只读 specs 受保护）"""
        if adapter_id == "generic":
            return {"success": False, "error": "内置通用基准适配器不可删除"}
        ad = self.get_adapter_exact(adapter_id)
        if not ad or not ad.file_path or not os.path.exists(ad.file_path):
            return {"success": False, "error": f"未找到可删除的适配器: {adapter_id}"}
        if self.user_specs_dir is not None:
            if Path(ad.file_path).resolve().parent != self.user_specs_dir.resolve():
                return {"success": False, "error": f"内置适配器 [{adapter_id}] 受保护，不可删除"}

        try:
            os.remove(ad.file_path)
            self.reload()
            return {"success": True, "message": f"已删除适配器 [{adapter_id}]"}
        except Exception as e:
            return {"success": False, "error": str(e)}

    def test_adapter_against_directory(
        self,
        adapter_id: str,
        root_dir: str,
        raw_yaml: Optional[str] = None,
    ) -> Dict[str, Any]:
        """实测指定适配器（或编辑器内未保存的 YAML 草稿）在给定本地目录的识别与入口探测效果"""
        ad: Optional[BaseAdapter] = None
        if raw_yaml is not None and raw_yaml.strip():
            try:
                parsed = yaml.safe_load(raw_yaml)
                if not isinstance(parsed, dict):
                    return {"success": False, "error": "YAML 解析结果必须是键值对字典"}
                if "adapter_id" not in parsed:
                    parsed["adapter_id"] = normalize_adapter_id(adapter_id) or "draft_adapter"
                spec = AdapterSpec(**parsed)
                ad = YamlDeclarativeAdapter(spec=spec, raw_yaml=raw_yaml, file_path="(draft)")
            except Exception as e:
                return {"success": False, "error": f"YAML 语法或契约校验失败: {e}"}
        else:
            ad = self.get_adapter_exact(adapter_id)
            if not ad:
                return {"success": False, "error": f"未找到适配器: {adapter_id}"}

        if not root_dir or not os.path.exists(root_dir):
            return {"success": False, "error": f"本地路径不存在: {root_dir}"}

        match_res = ad.match_directory(root_dir)
        return {
            "success": True,
            "adapter_id": ad.adapter_id,
            "adapter_name": ad.name,
            "root_dir": root_dir,
            **match_res,
        }


adapter_registry = AdapterRegistry()

