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
import json
import os
import re
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

import yaml

from gab.core.io_utils import write_text_atomic
from gab.core.win_utils import get_app_base_dir, get_resource_root, resolve_tool_root_dir
from gab.adapters.base import (
    AdapterSpec,
    BaseAdapter,
    GenericScriptAdapter,
    YamlDeclarativeAdapter,
)
from gab.adapters.draft_builder import build_adapter_draft as _build_adapter_draft
from gab.adapters.draft_builder import normalize_adapter_id
from gab.adapters.schema import SAFE_ADAPTER_ID_RE as _SAFE_ADAPTER_ID_RE

SPECS_DIR = get_resource_root() / "gab" / "adapters" / "specs"
USER_SPECS_DIR = get_app_base_dir() / "data" / "adapters"
CATALOG_SPECS_DIR = USER_SPECS_DIR / "catalog"
CATALOG_MANIFEST_FILENAME = "manifest.json"
TEMPLATE_FILENAME = "template_adapter.yml"
_SAFE_ADAPTER_FILE_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")


def _adapter_file_slug(adapter_id: str) -> str:
    raw = (adapter_id or "").strip()
    if raw.startswith("adapter_"):
        raw = raw[len("adapter_"):]
    return raw


class AdapterRegistry:
    """统一脚本适配器注册表与生命周期管理器（三层加载：内置 specs < 目录订阅 data/adapters/catalog < 本地覆写 data/adapters）"""

    def __init__(
        self,
        specs_dir: Optional[Path] = None,
        user_specs_dir: Optional[Path] = None,
        catalog_specs_dir: Optional[Path] = None,
    ):
        self._lock = threading.RLock()
        self.specs_dir = specs_dir or SPECS_DIR
        self.user_specs_dir: Optional[Path] = (
            user_specs_dir if user_specs_dir is not None else (USER_SPECS_DIR if specs_dir is None else None)
        )
        if catalog_specs_dir is not None:
            self.catalog_specs_dir: Optional[Path] = catalog_specs_dir
        elif self.user_specs_dir is not None:
            self.catalog_specs_dir = self.user_specs_dir / "catalog"
        else:
            self.catalog_specs_dir = None

        self.specs_dir.mkdir(parents=True, exist_ok=True)
        if self.user_specs_dir is not None:
            self.user_specs_dir.mkdir(parents=True, exist_ok=True)
        if self.catalog_specs_dir is not None:
            self.catalog_specs_dir.mkdir(parents=True, exist_ok=True)
        self._adapters: Dict[str, BaseAdapter] = {}
        self._builtin_ids: Set[str] = {"generic"}
        self._catalog_adapters: Dict[str, BaseAdapter] = {}
        self._local_ids: Set[str] = set()
        self.reload()

    @property
    def _writable_specs_dir(self) -> Path:
        return self.user_specs_dir if self.user_specs_dir is not None else self.specs_dir

    @property
    def _has_separate_user_dir(self) -> bool:
        return (
            self.user_specs_dir is not None
            and self.user_specs_dir.resolve() != self.specs_dir.resolve()
        )

    def _read_catalog_manifest(self) -> Dict[str, Dict[str, Any]]:
        if self.catalog_specs_dir is None:
            return {}
        manifest_path = self.catalog_specs_dir / CATALOG_MANIFEST_FILENAME
        if not manifest_path.is_file():
            return {}
        try:
            data = json.loads(manifest_path.read_text(encoding="utf-8"))
            items = data.get("adapters") if isinstance(data, dict) else None
            if isinstance(items, dict):
                return {str(k): v for k, v in items.items() if isinstance(v, dict)}
        except Exception:
            pass
        return {}

    def _load_specs_from_dir(
        self,
        target_dir: Path,
        new_adapters: Dict[str, BaseAdapter],
        *,
        layer: str,
        builtin_ids: Set[str],
        catalog_ids: Set[str],
        local_ids: Set[str],
        catalog_adapters: Dict[str, BaseAdapter],
        catalog_manifest: Optional[Dict[str, Dict[str, Any]]] = None,
    ) -> None:
        if not target_dir.exists():
            return
        pattern_files = sorted(
            glob.glob(str(target_dir / "*.yml")) + glob.glob(str(target_dir / "*.yaml"))
        )
        manifest = catalog_manifest or {}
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
                adapter = YamlDeclarativeAdapter(
                    spec=spec,
                    raw_yaml=content,
                    file_path=fpath,
                )
                if layer == "builtin":
                    builtin_ids.add(aid)
                    adapter.source_layer = "builtin"
                    adapter.is_builtin = True
                    adapter.is_user_override = False
                    adapter.is_deletable = False
                    adapter.delete_action = "none"
                elif layer == "catalog":
                    catalog_ids.add(aid)
                    meta = manifest.get(aid) or {}
                    adapter.source_layer = "catalog"
                    adapter.catalog_version = str(meta.get("version") or spec.version)
                    adapter.catalog_sha256 = str(meta.get("sha256") or "")
                    has_builtin_base = aid in builtin_ids
                    adapter.is_builtin = has_builtin_base
                    adapter.is_user_override = False
                    adapter.is_deletable = True
                    adapter.delete_action = "reset" if has_builtin_base else "delete"
                    catalog_adapters[aid] = adapter
                else:
                    local_ids.add(aid)
                    adapter.source_layer = "local"
                    has_builtin_base = aid in builtin_ids
                    has_catalog_base = aid in catalog_ids
                    is_override = has_builtin_base or has_catalog_base
                    adapter.is_builtin = has_builtin_base
                    adapter.is_user_override = is_override
                    adapter.is_deletable = True
                    adapter.delete_action = "reset" if is_override else "delete"
                    if has_catalog_base and aid in catalog_adapters:
                        adapter.catalog_version = catalog_adapters[aid].catalog_version
                        adapter.catalog_sha256 = catalog_adapters[aid].catalog_sha256
                new_adapters[aid] = adapter
            except Exception as e:
                print(f"[AdapterRegistry] 加载适配器失败 {fpath}: {e}")

    def reload(self):
        """按三层优先级原子加载：Layer 0 内置 specs < Layer 1 目录订阅 catalog < Layer 2 本地覆写 user_specs"""
        with self._lock:
            new_adapters: Dict[str, BaseAdapter] = {}
            builtin_ids: Set[str] = {"generic"}
            catalog_ids: Set[str] = set()
            local_ids: Set[str] = set()
            catalog_adapters: Dict[str, BaseAdapter] = {}

            generic = GenericScriptAdapter()
            generic.source_layer = "builtin"
            generic.is_builtin = True
            generic.is_user_override = False
            generic.is_deletable = False
            generic.delete_action = "none"
            new_adapters[generic.adapter_id] = generic

            if self._has_separate_user_dir:
                self._load_specs_from_dir(
                    self.specs_dir,
                    new_adapters,
                    layer="builtin",
                    builtin_ids=builtin_ids,
                    catalog_ids=catalog_ids,
                    local_ids=local_ids,
                    catalog_adapters=catalog_adapters,
                )
                if self.catalog_specs_dir is not None:
                    self._load_specs_from_dir(
                        self.catalog_specs_dir,
                        new_adapters,
                        layer="catalog",
                        builtin_ids=builtin_ids,
                        catalog_ids=catalog_ids,
                        local_ids=local_ids,
                        catalog_adapters=catalog_adapters,
                        catalog_manifest=self._read_catalog_manifest(),
                    )
                assert self.user_specs_dir is not None
                self._load_specs_from_dir(
                    self.user_specs_dir,
                    new_adapters,
                    layer="local",
                    builtin_ids=builtin_ids,
                    catalog_ids=catalog_ids,
                    local_ids=local_ids,
                    catalog_adapters=catalog_adapters,
                )
            else:
                if self.catalog_specs_dir is not None:
                    self._load_specs_from_dir(
                        self.catalog_specs_dir,
                        new_adapters,
                        layer="catalog",
                        builtin_ids=builtin_ids,
                        catalog_ids=catalog_ids,
                        local_ids=local_ids,
                        catalog_adapters=catalog_adapters,
                        catalog_manifest=self._read_catalog_manifest(),
                    )
                self._load_specs_from_dir(
                    self.specs_dir,
                    new_adapters,
                    layer="local",
                    builtin_ids=builtin_ids,
                    catalog_ids=catalog_ids,
                    local_ids=local_ids,
                    catalog_adapters=catalog_adapters,
                )

            self._adapters = new_adapters
            self._builtin_ids = builtin_ids
            self._catalog_adapters = catalog_adapters
            self._local_ids = local_ids

    def get_layer_state(self, adapter_id: str) -> Dict[str, Any]:
        """返回指定适配器在三层中的安装与覆盖状态（供在线目录服务计算状态徽标）"""
        aid = (adapter_id or "").strip()
        with self._lock:
            catalog_ad = self._catalog_adapters.get(aid)
            return {
                "has_builtin": aid in self._builtin_ids,
                "has_catalog": catalog_ad is not None,
                "catalog_version": catalog_ad.catalog_version if catalog_ad else "",
                "catalog_sha256": catalog_ad.catalog_sha256 if catalog_ad else "",
                "has_local_override": aid in self._local_ids,
                "active_layer": self._adapters[aid].source_layer if aid in self._adapters else "",
            }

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
        if not _SAFE_ADAPTER_ID_RE.fullmatch(clean_aid):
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
            safe_slug = _adapter_file_slug(spec.adapter_id)
            if (
                not safe_slug
                or not _SAFE_ADAPTER_FILE_SLUG_RE.fullmatch(safe_slug)
                or f"{safe_slug}.yml".lower() == TEMPLATE_FILENAME.lower()
            ):
                return {"success": False, "error": "adapter_id 无法生成合法且非保留的适配器文件名"}
            specs_root = self._writable_specs_dir.resolve()
            fpath = (specs_root / f"{safe_slug}.yml").resolve()
            if fpath.parent != specs_root:
                return {"success": False, "error": "适配器目标路径越界"}

            with self._lock:
                if fpath.exists():
                    existing_aid = ""
                    try:
                        existing_doc = yaml.safe_load(fpath.read_text(encoding="utf-8"))
                        if isinstance(existing_doc, dict):
                            existing_aid = str(existing_doc.get("adapter_id") or "").strip()
                    except Exception:
                        existing_aid = ""
                    if existing_aid != spec.adapter_id:
                        return {
                            "success": False,
                            "error": f"适配器文件名 {fpath.name} 已被其他适配器占用，请更换 adapter_id",
                        }
                for aid in self._adapters:
                    if aid != spec.adapter_id and _adapter_file_slug(aid) == safe_slug:
                        return {
                            "success": False,
                            "error": f"适配器 ID 与已注册适配器 [{aid}] 文件名冲突，请更换 adapter_id",
                        }

                write_text_atomic(fpath, raw_yaml)
                self.reload()
                detail = self.get_adapter_detail(spec.adapter_id)
            return {
                "success": True,
                "message": f"适配器 [{spec.name}] 已保存并即时生效",
                "adapter": detail,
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

    def delete_adapter(self, adapter_id: str) -> Dict[str, Any]:
        """删除自定义/目录 YAML 适配器，或移除用户覆写层以回退到下层（目录/内置）默认"""
        if adapter_id == "generic":
            return {"success": False, "error": "内置通用基准适配器不可删除"}
        with self._lock:
            ad = self._adapters.get(adapter_id)
            if not ad:
                return {"success": False, "error": f"未找到可删除的适配器: {adapter_id}"}
            if not ad.is_deletable:
                return {"success": False, "error": f"内置适配器 [{adapter_id}] 受保护，不可删除"}
            if not ad.file_path or not os.path.exists(ad.file_path):
                return {"success": False, "error": f"未找到可删除的适配器文件: {adapter_id}"}

            resolved_parent = Path(ad.file_path).resolve().parent
            allowed_parents: List[Path] = []
            if self._has_separate_user_dir and self.user_specs_dir is not None:
                allowed_parents.append(self.user_specs_dir.resolve())
            elif not self._has_separate_user_dir:
                allowed_parents.append(self.specs_dir.resolve())
            if self.catalog_specs_dir is not None:
                allowed_parents.append(self.catalog_specs_dir.resolve())

            if resolved_parent not in allowed_parents:
                return {"success": False, "error": f"内置适配器 [{adapter_id}] 受保护，不可删除"}

            deleting_catalog_file = (
                self.catalog_specs_dir is not None
                and resolved_parent == self.catalog_specs_dir.resolve()
            )
            action = ad.delete_action if ad.delete_action in ("delete", "reset") else "delete"
            try:
                os.remove(ad.file_path)
                if deleting_catalog_file and self.catalog_specs_dir is not None:
                    self._remove_catalog_manifest_entry(adapter_id)
                self.reload()
                restored_detail = self.get_adapter_detail(adapter_id) if action == "reset" else None
                message = (
                    f"已移除适配器 [{adapter_id}] 的自定义覆盖并恢复下层默认"
                    if action == "reset"
                    else f"已删除适配器 [{adapter_id}]"
                )
                return {
                    "success": True,
                    "action": action,
                    "message": message,
                    "adapter": restored_detail,
                }
            except Exception as e:
                return {"success": False, "error": str(e)}

    def _remove_catalog_manifest_entry(self, adapter_id: str) -> None:
        if self.catalog_specs_dir is None:
            return
        manifest_path = self.catalog_specs_dir / CATALOG_MANIFEST_FILENAME
        if not manifest_path.is_file():
            return
        try:
            data = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("adapters"), dict):
                data["adapters"].pop(adapter_id, None)
                write_text_atomic(manifest_path, json.dumps(data, ensure_ascii=False, indent=2))
        except Exception:
            pass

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

        resolved_root = resolve_tool_root_dir(root_dir)
        if not resolved_root or not os.path.exists(resolved_root):
            return {"success": False, "error": f"本地路径不存在: {root_dir}"}

        match_res = ad.match_directory(resolved_root)
        return {
            "success": True,
            "adapter_id": ad.adapter_id,
            "adapter_name": ad.name,
            "root_dir": resolved_root,
            **match_res,
        }


adapter_registry = AdapterRegistry()

