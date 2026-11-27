# -*- coding: utf-8 -*-
"""统一脚本适配器中心路由"""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from gab.adapters.registry import adapter_registry
from gab.services.remote_access import require_local_request

router = APIRouter()


class SaveAdapterYamlRequest(BaseModel):
    raw_yaml: str


class CreateAdapterRequest(BaseModel):
    adapter_id: str
    name: str
    description: str = ""


class TestAdapterRequest(BaseModel):
    root_dir: str


@router.get("/api/adapters")
def list_registered_adapters():
    return {"success": True, "adapters": adapter_registry.list_adapters()}


@router.post("/api/adapters/create", dependencies=[Depends(require_local_request)])
def create_new_adapter(req: CreateAdapterRequest):
    res = adapter_registry.create_adapter(req.adapter_id, req.name, req.description)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "创建失败"))
    return res


@router.get("/api/adapters/{adapter_id}")
def get_adapter_detail(adapter_id: str):
    item = adapter_registry.get_adapter_detail(adapter_id)
    if not item:
        raise HTTPException(status_code=404, detail="未找到该适配器")
    return {"success": True, "adapter": item}


@router.post("/api/adapters/{adapter_id}", dependencies=[Depends(require_local_request)])
def save_adapter_definition(adapter_id: str, req: SaveAdapterYamlRequest):
    res = adapter_registry.save_adapter_yaml(adapter_id, req.raw_yaml)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "保存失败"))
    return res


@router.delete("/api/adapters/{adapter_id}", dependencies=[Depends(require_local_request)])
def delete_adapter_spec(adapter_id: str):
    res = adapter_registry.delete_adapter(adapter_id)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "删除失败"))
    return res


@router.post("/api/adapters/{adapter_id}/test", dependencies=[Depends(require_local_request)])
def test_adapter_against_local_dir(adapter_id: str, req: TestAdapterRequest):
    return adapter_registry.test_adapter_against_directory(adapter_id, req.root_dir)
