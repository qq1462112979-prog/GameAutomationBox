# -*- coding: utf-8 -*-
"""统一脚本适配器中心路由"""

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from gab.adapters.registry import adapter_registry
from gab.services.adapter_catalog import adapter_catalog_service
from gab.services.remote_access import require_local_request

router = APIRouter()


class SaveAdapterYamlRequest(BaseModel):
    raw_yaml: str


class DraftAdapterRequest(BaseModel):
    adapter_id: str
    name: str = ""
    description: str = ""
    root_dir: str = ""


class TestAdapterRequest(BaseModel):
    root_dir: str
    raw_yaml: Optional[str] = None


class AdapterSummaryResponse(BaseModel):
    adapter_id: str
    name: str
    version: str
    author: str
    description: str
    has_cli_flags: bool
    supports_help_probe: bool
    supports_schema_edit: bool
    has_config_files: bool
    has_task_sequence: bool
    execution_mode: str
    takeover_mode: str
    web_enabled: bool
    web_launch_mode: str
    web_single_instance: bool
    is_builtin: bool
    is_user_override: bool
    is_deletable: bool
    delete_action: str
    source_layer: str = "builtin"
    catalog_version: str = ""
    min_gab_version: str = ""
    tags: List[str] = Field(default_factory=list)
    github_repo: str = ""
    update_method: str = "github_release"
    installable: bool = False
    default_install_folder: str = ""
    install_notes: str = ""
    cli_options: List[Dict[str, Any]] = Field(default_factory=list)
    cli_presets: List[Dict[str, Any]] = Field(default_factory=list)


class AdapterListResponse(BaseModel):
    success: bool
    adapters: List[AdapterSummaryResponse]


class AdapterDetailEnvelopeResponse(BaseModel):
    success: bool
    adapter: Dict[str, Any]


class AdapterSaveResponse(BaseModel):
    success: bool
    message: str = ""
    adapter: Optional[Dict[str, Any]] = None


class AdapterDeleteResponse(BaseModel):
    success: bool
    action: str = "delete"
    message: str = ""
    adapter: Optional[Dict[str, Any]] = None


class AdapterDraftResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    success: bool
    is_draft: bool = True
    adapter_id: str = ""
    raw_yaml: str = ""


class AdapterTestResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    success: bool
    adapter_id: Optional[str] = None
    adapter_name: Optional[str] = None
    root_dir: Optional[str] = None
    matched: Optional[bool] = None
    score: Optional[int] = None
    error: Optional[str] = None


@router.get("/api/adapters", response_model=AdapterListResponse)
def list_registered_adapters():
    return {"success": True, "adapters": adapter_registry.list_adapters()}


@router.get("/api/adapters/catalog")
def list_online_adapter_catalog(refresh: bool = False):
    """获取在线适配器目录并合并本地安装/覆写状态（静态索引 + ETag 缓存，零 API 限流）"""
    try:
        return adapter_catalog_service.list_catalog_adapters(force_refresh=refresh)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"获取在线适配器目录失败: {exc}")


@router.post(
    "/api/adapters/catalog/{adapter_id}/install",
    dependencies=[Depends(require_local_request)],
)
def install_online_adapter(adapter_id: str, refresh: bool = False):
    """从在线目录下载、校验并安装/升级适配器至 data/adapters/catalog/"""
    res = adapter_catalog_service.install_catalog_adapter(adapter_id, force_refresh=refresh)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "安装在线适配器失败"))
    return res


@router.delete(
    "/api/adapters/catalog/{adapter_id}",
    dependencies=[Depends(require_local_request)],
)
def uninstall_online_adapter(adapter_id: str):
    """卸载已订阅的在线目录适配器"""
    res = adapter_catalog_service.uninstall_catalog_adapter(adapter_id)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "卸载在线适配器失败"))
    return res


@router.post(
    "/api/adapters/draft",
    dependencies=[Depends(require_local_request)],
    response_model=AdapterDraftResponse,
)
def generate_adapter_draft(req: DraftAdapterRequest):
    res = adapter_registry.build_adapter_draft(
        adapter_id=req.adapter_id,
        name=req.name,
        description=req.description,
        root_dir=req.root_dir,
    )
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "生成适配器草稿失败"))
    return res


@router.get("/api/adapters/{adapter_id}", response_model=AdapterDetailEnvelopeResponse)
def get_adapter_detail(adapter_id: str):
    item = adapter_registry.get_adapter_detail(adapter_id)
    if not item:
        raise HTTPException(status_code=404, detail="未找到该适配器")
    return {"success": True, "adapter": item}


@router.post(
    "/api/adapters/{adapter_id}",
    dependencies=[Depends(require_local_request)],
    response_model=AdapterSaveResponse,
)
def save_adapter_definition(adapter_id: str, req: SaveAdapterYamlRequest):
    res = adapter_registry.save_adapter_yaml(adapter_id, req.raw_yaml)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "保存失败"))
    return res


@router.delete(
    "/api/adapters/{adapter_id}",
    dependencies=[Depends(require_local_request)],
    response_model=AdapterDeleteResponse,
)
def delete_adapter_spec(adapter_id: str):
    res = adapter_registry.delete_adapter(adapter_id)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "删除失败"))
    return res


@router.post(
    "/api/adapters/{adapter_id}/test",
    dependencies=[Depends(require_local_request)],
    response_model=AdapterTestResponse,
)
def test_adapter_against_local_dir(adapter_id: str, req: TestAdapterRequest):
    return adapter_registry.test_adapter_against_directory(
        adapter_id,
        req.root_dir,
        raw_yaml=req.raw_yaml,
    )
