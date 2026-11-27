# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 通用外部配置读写与任务序列探测引擎 (Config Schema Engine)

核心职责（100% 声明式驱动，内核零工具特判）：
1. 安全路径解析（防止相对路径越界目录遍历）
2. 通用结构化配置读写与语法校验（支持 JSON / YAML / INI / TEXT，原子写回）
3. 多形态账号实例与任务序列探测：
   - single: 单文件固定序列
   - index_file: 独立索引文件 + 按实例占位符定位分文件（如 ZZZAuto one_dragon.yml + config/01/one_dragon/_group.yml）
   - embedded_list: 单文件内嵌多实例数组（如 MaaFgo config/mxu-MaaFgo.json -> instances[]）
4. 任务序列双储存范式：
   - object_list: 对象列表（排序即数组顺序，开关由字段控制）
   - split_order_and_enabled: 分离双数组（order_path + enabled_list_path）
5. 外科手术式增量写回（只修改顺序、启用开关与可选激活实例标记，完整保留工具私有 optionValues/settings 等扩展字段）
"""

from __future__ import annotations

import configparser
import io
import json
import os
import tempfile
from typing import Any, Dict, List, Optional, Tuple

import yaml


SUPPORTED_FORMATS = ("json", "yaml", "yml", "ini", "text")


def normalize_format(fmt: str, path: str = "") -> str:
    norm = (fmt or "").strip().lower()
    if norm == "yml":
        return "yaml"
    if norm in ("json", "yaml", "ini", "text"):
        return norm
    ext = os.path.splitext(path)[1].lower()
    if ext == ".json":
        return "json"
    if ext in (".yml", ".yaml"):
        return "yaml"
    if ext in (".ini", ".cfg", ".conf"):
        return "ini"
    return "text"


def resolve_safe_tool_path(root_dir: str, rel_path: str) -> str:
    """将工具相对路径解析为受限于 root_dir 内部的真实绝对路径，阻止目录穿越及符号链接/联接逃逸"""
    if not root_dir or not rel_path:
        raise ValueError("工具根目录或目标配置路径为空")
    norm_root = os.path.realpath(root_dir.strip('"').strip("'"))
    if os.path.isabs(rel_path):
        raise ValueError(f"配置文件路径必须为相对路径: {rel_path}")
    target = os.path.realpath(os.path.join(norm_root, rel_path))
    try:
        common = os.path.commonpath([os.path.normcase(norm_root), os.path.normcase(target)])
    except ValueError as exc:
        raise ValueError(f"非法路径跨盘符越界: {rel_path}") from exc
    if common != os.path.normcase(norm_root):
        raise ValueError(f"配置文件路径越界至工具目录之外: {rel_path}")
    return target


def read_dotted_value(data: Any, dotted_path: str, default: Any = None) -> Any:
    if not dotted_path:
        return data
    cur = data
    for part in dotted_path.split("."):
        if not part:
            continue
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            return default
    return cur


def write_dotted_value(data: Dict[str, Any], dotted_path: str, value: Any) -> bool:
    if not dotted_path or not isinstance(data, dict):
        return False
    parts = [p for p in dotted_path.split(".") if p]
    if not parts:
        return False
    cur: Dict[str, Any] = data
    for part in parts[:-1]:
        nxt = cur.get(part)
        if not isinstance(nxt, dict):
            nxt = {}
            cur[part] = nxt
        cur = nxt
    cur[parts[-1]] = value
    return True


def _ini_to_dict(raw_text: str) -> Dict[str, Dict[str, str]]:
    cp = configparser.ConfigParser(interpolation=None)
    cp.optionxform = lambda optionstr: optionstr
    cp.read_string(raw_text or "")
    out: Dict[str, Dict[str, str]] = {}
    if cp.defaults():
        out["DEFAULT"] = dict(cp.defaults())
    for sec in cp.sections():
        out[sec] = dict(cp.items(sec, raw=True))
    return out


def _dict_to_ini_text(data: Dict[str, Any]) -> str:
    cp = configparser.ConfigParser(interpolation=None)
    cp.optionxform = lambda optionstr: optionstr
    for sec, vals in (data or {}).items():
        if not isinstance(vals, dict):
            continue
        if sec == "DEFAULT":
            for k, v in vals.items():
                cp["DEFAULT"][str(k)] = "" if v is None else str(v)
        else:
            cp.add_section(sec)
            for k, v in vals.items():
                cp[sec][str(k)] = "" if v is None else str(v)
    buf = io.StringIO()
    cp.write(buf)
    return buf.getvalue()


def parse_config_text(raw_text: str, fmt: str) -> Any:
    norm_fmt = normalize_format(fmt)
    if norm_fmt == "json":
        return json.loads(raw_text) if raw_text.strip() else {}
    if norm_fmt == "yaml":
        loaded = yaml.safe_load(raw_text)
        return {} if loaded is None else loaded
    if norm_fmt == "ini":
        return _ini_to_dict(raw_text)
    return raw_text


def serialize_config_data(data: Any, fmt: str) -> str:
    norm_fmt = normalize_format(fmt)
    if norm_fmt == "json":
        return json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    if norm_fmt == "yaml":
        return yaml.safe_dump(data, allow_unicode=True, sort_keys=False, default_flow_style=False)
    if norm_fmt == "ini":
        if not isinstance(data, dict):
            raise ValueError("INI 配置数据必须为节(Section)映射字典")
        return _dict_to_ini_text(data)
    return str(data if data is not None else "")


def read_structured_file(abs_path: str, fmt: str) -> Tuple[Any, str]:
    with open(abs_path, "r", encoding="utf-8-sig") as f:
        raw_text = f.read()
    return parse_config_text(raw_text, fmt), raw_text


def write_bytes_atomic(abs_path: str, payload: bytes) -> None:
    parent = os.path.dirname(abs_path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".gab_cfg_", suffix=".tmp", dir=parent or None)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(payload)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, abs_path)
    except Exception:
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except Exception:
            pass
        raise


def write_structured_file_atomic(abs_path: str, fmt: str, data: Any) -> str:
    text = serialize_config_data(data, fmt)
    # 写前二次回读校验，确保输出内容可被同一解析器无损读回
    parse_config_text(text, fmt)
    write_bytes_atomic(abs_path, text.encode("utf-8"))
    return text


def _format_instance_dir(raw_id: Any, dir_format: str) -> str:
    if raw_id is None:
        return ""
    fmt = (dir_format or "{id}").strip()
    if fmt == "{id}":
        return str(raw_id)
    try:
        if isinstance(raw_id, str) and raw_id.isdigit() and ("d}" in fmt or ":0" in fmt):
            return fmt.format(id=int(raw_id))
        return fmt.format(id=raw_id)
    except Exception:
        return str(raw_id)


def _render_template(template: str, instance: Optional[Dict[str, Any]]) -> str:
    if not template:
        return ""
    inst = instance or {}
    return (
        template.replace("{instance_id}", str(inst.get("id", "")))
        .replace("{instance_dir}", str(inst.get("dir", inst.get("id", ""))))
        .replace("{instance_name}", str(inst.get("label", inst.get("id", ""))))
        .replace("{instance_label}", str(inst.get("label", inst.get("id", ""))))
    )


def _format_dict_meta_entry(val: Any, is_mxu: bool) -> str:
    if not isinstance(val, dict):
        if isinstance(val, list):
            return ", ".join(str(x) for x in val) if val else ""
        return str(val) if val not in (None, "") else ""
    if is_mxu:
        if val.get("caseName") not in (None, ""):
            return str(val["caseName"])
        if str(val.get("type") or "").lower() == "switch" and "value" in val:
            return "开" if val["value"] else "关"
        if isinstance(val.get("values"), dict) and val["values"]:
            return ", ".join(str(iv) for iv in val["values"].values() if iv not in (None, ""))
        return str(val["value"]) if val.get("value") not in (None, "") else ""
    return ", ".join(f"{sk}={sv}" for sk, sv in val.items() if sv not in (None, ""))


def _format_task_meta_summary(meta_val: Any, meta_format: str = "auto") -> str:
    """只读参数预览摘要提取（按 meta_format 显式区分 MXU 方言与通用键值，保留全部非空项以免截断活跃键）"""
    if meta_val in (None, "", {}, []):
        return ""
    if isinstance(meta_val, (str, int, float, bool)):
        return str(meta_val)[:500]
    if isinstance(meta_val, list):
        return ", ".join(str(x) for x in meta_val)[:500]
    if isinstance(meta_val, dict):
        fmt = (meta_format or "auto").strip().lower()
        is_mxu = fmt == "mxu_options" or (
            fmt == "auto"
            and any(isinstance(v, dict) and ("caseName" in v or str(v.get("type") or "").lower() == "switch" or "values" in v) for v in meta_val.values())
        )
        parts = [f"{str(k).strip()}: {txt}" for k, v in meta_val.items() if (txt := _format_dict_meta_entry(v, is_mxu))]
        return " · ".join(parts)[:500]
    return ""


def _load_external_label_map(seq_spec: Any, root_dir: str) -> Dict[str, str]:
    merged: Dict[str, str] = {}
    for src in getattr(seq_spec, "label_sources", []) or []:
        if not isinstance(src, dict):
            continue
        rel = str(src.get("path") or "").strip()
        if not rel:
            continue
        try:
            abs_p = resolve_safe_tool_path(root_dir, rel)
            if not os.path.isfile(abs_p):
                continue
            fmt = normalize_format(str(src.get("format") or ""), abs_p)
            data, _ = read_structured_file(abs_p, fmt)
            items_path = str(src.get("items_path") or "").strip()
            items = read_dotted_value(data, items_path, []) if items_path else data
            id_field = str(src.get("id_field") or "name").strip()
            label_field = str(src.get("label_field") or "label").strip()
            if isinstance(items, list):
                for entry in items:
                    if isinstance(entry, dict):
                        k = str(entry.get(id_field) or "").strip()
                        lbl = str(entry.get(label_field) or "").strip()
                        if k and lbl:
                            merged[k] = lbl
        except Exception:
            continue
    for k, v in (getattr(seq_spec, "label_map", {}) or {}).items():
        if k and v:
            merged[str(k)] = str(v)
    return merged


def _discover_instances_for_source(
    seq_spec: Any, root_dir: str
) -> Tuple[List[Dict[str, Any]], str, Optional[Dict[str, Any]]]:
    """根据声明式规则探测实例列表，返回 (instances, active_instance_id, loaded_root_data_if_embedded)"""
    mode = (getattr(seq_spec, "instance_mode", "single") or "single").strip().lower()
    if mode == "single":
        return [{"id": "default", "dir": "", "label": "默认配置", "active": True}], "default", None

    if mode == "index_file":
        idx_rel = (seq_spec.index_path or "").strip()
        if not idx_rel:
            return [], "", None
        abs_idx = resolve_safe_tool_path(root_dir, idx_rel)
        if not os.path.isfile(abs_idx):
            return [], "", None
        idx_data, _ = read_structured_file(abs_idx, normalize_format(seq_spec.format, abs_idx))
        raw_list = read_dotted_value(idx_data, seq_spec.instances_path or "instance_list", [])
        if not isinstance(raw_list, list):
            return [], "", None
        instances: List[Dict[str, Any]] = []
        active_id = ""
        for item in raw_list:
            if not isinstance(item, dict):
                continue
            raw_id = item.get(seq_spec.instance_id_field or "idx")
            if raw_id is None:
                continue
            sid = str(raw_id)
            lbl = str(item.get(seq_spec.instance_label_field or "name") or sid)
            is_act = bool(item.get(seq_spec.instance_active_field)) if seq_spec.instance_active_field else False
            if is_act and not active_id:
                active_id = sid
            instances.append({
                "id": sid,
                "dir": _format_instance_dir(raw_id, seq_spec.instance_dir_format or "{id}"),
                "label": lbl,
                "active": is_act,
            })
        if not active_id and instances:
            active_id = instances[0]["id"]
            instances[0]["active"] = True
        return instances, active_id, None

    if mode == "embedded_list":
        rel_p = (seq_spec.path_template or "").strip()
        if not rel_p:
            return [], "", None
        abs_p = resolve_safe_tool_path(root_dir, rel_p)
        if not os.path.isfile(abs_p):
            return [], "", None
        data, _ = read_structured_file(abs_p, normalize_format(seq_spec.format, abs_p))
        raw_list = read_dotted_value(data, seq_spec.instances_path or "instances", [])
        if not isinstance(raw_list, list):
            return [], "", data
        active_id = ""
        for ap in (seq_spec.active_instance_id_path, seq_spec.fallback_active_id_path):
            if ap:
                val = read_dotted_value(data, ap)
                if val not in (None, ""):
                    active_id = str(val)
                    break
        instances = []
        for item in raw_list:
            if not isinstance(item, dict):
                continue
            raw_id = item.get(seq_spec.instance_id_field or "id")
            if raw_id is None:
                continue
            sid = str(raw_id)
            lbl = str(item.get(seq_spec.instance_label_field or "name") or sid)
            instances.append({
                "id": sid,
                "dir": sid,
                "label": lbl,
                "active": (sid == active_id) if active_id else False,
            })
        if instances and not any(i["active"] for i in instances):
            active_id = instances[0]["id"]
            instances[0]["active"] = True
        return instances, active_id, data

    raise ValueError(f"未知的 instance_mode: {mode}")


def _extract_tasks_from_container(
    container: Any, seq_spec: Any, labels: Dict[str, str]
) -> List[Dict[str, Any]]:
    storage_mode = (getattr(seq_spec, "storage_mode", "object_list") or "object_list").strip().lower()
    tasks: List[Dict[str, Any]] = []

    if storage_mode == "split_order_and_enabled":
        order_list = read_dotted_value(container, seq_spec.order_path or "app_order", [])
        enabled_list = read_dotted_value(container, seq_spec.enabled_list_path or "app_run_list", [])
        if not isinstance(order_list, list):
            order_list = []
        enabled_set = set(str(x) for x in (enabled_list if isinstance(enabled_list, list) else []))
        seen = set()
        ordered_ids = [str(x) for x in order_list if str(x)]
        for extra in (enabled_list if isinstance(enabled_list, list) else []):
            s_extra = str(extra)
            if s_extra and s_extra not in ordered_ids:
                ordered_ids.append(s_extra)
        for idx, tid in enumerate(ordered_ids):
            if tid in seen:
                continue
            seen.add(tid)
            tasks.append({
                "id": tid,
                "name": tid,
                "label": labels.get(tid, tid),
                "enabled": tid in enabled_set,
                "order": idx,
                "meta": "",
            })
        return tasks

    items = read_dotted_value(container, seq_spec.items_path or "tasks", [])
    if not isinstance(items, list):
        return []
    id_field = seq_spec.id_field or "id"
    name_field = seq_spec.name_field or id_field
    label_field = seq_spec.label_field or ""
    enabled_field = seq_spec.enabled_field or "enabled"
    meta_field = seq_spec.meta_field or ""

    for idx, item in enumerate(items):
        if not isinstance(item, dict):
            continue
        tid = str(item.get(id_field) or item.get(name_field) or f"item_{idx}")
        tname = str(item.get(name_field) or tid)
        raw_lbl = str(item.get(label_field) or "").strip() if label_field else ""
        friendly = raw_lbl or labels.get(tid) or labels.get(tname) or tname
        enabled = bool(item.get(enabled_field, True)) if enabled_field else True
        meta = (
            _format_task_meta_summary(item.get(meta_field), meta_format=str(getattr(seq_spec, "meta_format", "auto") or "auto"))
            if meta_field
            else ""
        )
        tasks.append({
            "id": tid,
            "name": tname,
            "label": friendly,
            "enabled": enabled,
            "order": idx,
            "meta": meta,
        })
    return tasks


def _pick_sequence_spec(
    spec: Any, root_dir: str, sequence_key: str = "", instance_id: str = ""
) -> Tuple[Optional[Any], List[Dict[str, Any]], str, Optional[Dict[str, Any]], str, Optional[Dict[str, Any]], str]:
    """
    在 adapter.config_schema.task_sequences 中按优先级选择可用的序列配置源。
    返回: (seq_spec, instances, selected_instance_id, selected_inst_obj, rel_path, preloaded_data, error)
    """
    seq_specs = list(getattr(spec.config_schema, "task_sequences", []) or [])
    if not seq_specs:
        return None, [], "", None, "", None, "该适配器未声明任务序列契约 (config_schema.task_sequences)"

    candidates = [s for s in seq_specs if s.key == sequence_key] if sequence_key else seq_specs
    if sequence_key and not candidates:
        return None, [], "", None, "", None, f"未找到任务序列契约: {sequence_key}"

    last_diag = ""
    for seq_spec in candidates:
        try:
            instances, active_id, preloaded = _discover_instances_for_source(seq_spec, root_dir)
            chosen_id = instance_id or active_id
            inst_obj = next((i for i in instances if i["id"] == chosen_id), None)
            if inst_obj is None:
                if instance_id:
                    last_diag = f"未找到指定实例: {instance_id}"
                    continue
                if instances:
                    inst_obj = instances[0]
                    chosen_id = inst_obj["id"]
            rel_path = _render_template(seq_spec.path_template, inst_obj)
            if not rel_path:
                last_diag = f"[{seq_spec.key}] 未能解析配置文件路径"
                continue
            abs_p = resolve_safe_tool_path(root_dir, rel_path)
            if os.path.isfile(abs_p):
                return seq_spec, instances, chosen_id, inst_obj, rel_path, preloaded, ""
            last_diag = f"配置文件不存在: {rel_path}"
        except Exception as exc:
            last_diag = str(exc)
            continue

    return candidates[0], [], "", None, "", None, last_diag or "未检测到可用的任务序列配置文件"


def probe_task_sequence(
    spec: Any,
    root_dir: str,
    instance_id: str = "",
    sequence_key: str = "",
) -> Dict[str, Any]:
    """探测并返回工具的标准化任务序列视图"""
    if not root_dir or not os.path.isdir(root_dir):
        return {
            "supported": bool(getattr(spec.config_schema, "task_sequences", [])),
            "found": False,
            "error": "请先绑定有效的工具安装根目录 (root_dir)",
            "instances": [],
            "tasks": [],
        }

    seq_spec, instances, chosen_id, inst_obj, rel_path, preloaded, err = _pick_sequence_spec(
        spec, root_dir, sequence_key=sequence_key, instance_id=instance_id
    )
    if not seq_spec or err:
        return {
            "supported": bool(getattr(spec.config_schema, "task_sequences", [])),
            "found": False,
            "error": err or "未找到任务序列配置",
            "sequence_key": seq_spec.key if seq_spec else "",
            "sequence_label": seq_spec.label if seq_spec else "",
            "instances": instances,
            "instance_id": chosen_id,
            "source_path": rel_path,
            "tasks": [],
        }

    abs_p = resolve_safe_tool_path(root_dir, rel_path)
    fmt = normalize_format(seq_spec.format, abs_p)
    try:
        data = preloaded if preloaded is not None else read_structured_file(abs_p, fmt)[0]
    except Exception as exc:
        return {
            "supported": True,
            "found": False,
            "error": f"配置文件解析失败 ({rel_path}): {exc}",
            "sequence_key": seq_spec.key,
            "sequence_label": seq_spec.label,
            "instances": instances,
            "instance_id": chosen_id,
            "source_path": rel_path,
            "format": fmt,
            "tasks": [],
        }

    container: Any = data
    if (seq_spec.instance_mode or "").lower() == "embedded_list":
        raw_instances = read_dotted_value(data, seq_spec.instances_path or "instances", [])
        id_f = seq_spec.instance_id_field or "id"
        matched = next(
            (x for x in raw_instances if isinstance(x, dict) and str(x.get(id_f)) == chosen_id),
            None,
        )
        if matched is None:
            return {
                "supported": True,
                "found": False,
                "error": f"配置中未找到实例 ID: {chosen_id}",
                "sequence_key": seq_spec.key,
                "sequence_label": seq_spec.label,
                "instances": instances,
                "instance_id": chosen_id,
                "source_path": rel_path,
                "format": fmt,
                "tasks": [],
            }
        container = matched

    labels = _load_external_label_map(seq_spec, root_dir)
    tasks = _extract_tasks_from_container(container, seq_spec, labels)
    cli_hint = _render_template(seq_spec.cli_instance_flag or "", inst_obj)

    return {
        "supported": True,
        "found": True,
        "error": "",
        "sequence_key": seq_spec.key,
        "sequence_label": seq_spec.label,
        "instance_mode": seq_spec.instance_mode,
        "storage_mode": seq_spec.storage_mode,
        "instances": instances,
        "instance_id": chosen_id,
        "instance_label": inst_obj.get("label", chosen_id) if inst_obj else chosen_id,
        "cli_instance_hint": cli_hint,
        "source_path": rel_path,
        "format": fmt,
        "tasks": tasks,
        "available_sequences": [
            {"key": s.key, "label": s.label} for s in (spec.config_schema.task_sequences or [])
        ],
    }


def resolve_touched_files_for_sequence(
    spec: Any,
    root_dir: str,
    instance_id: str = "",
    sequence_key: str = "",
    set_active: bool = False,
) -> List[str]:
    """解析写入某任务序列前需要快照保护的相对路径列表"""
    seq_spec, _, _, _, rel_path, _, err = _pick_sequence_spec(
        spec, root_dir, sequence_key=sequence_key, instance_id=instance_id
    )
    if not seq_spec or err or not rel_path:
        return []
    touched: List[str] = [rel_path]
    if set_active and (seq_spec.instance_mode or "").lower() == "index_file" and seq_spec.index_path:
        if seq_spec.index_path not in touched:
            touched.append(seq_spec.index_path)
    return touched


def _apply_updates_to_object_list(
    raw_items: List[Any],
    tasks_payload: List[Dict[str, Any]],
    seq_spec: Any,
    controller_name: str = "",
) -> List[Any]:
    id_field = seq_spec.id_field or "id"
    name_field = seq_spec.name_field or id_field
    enabled_field = seq_spec.enabled_field or "enabled"
    extra_map_field = seq_spec.extra_enabled_map_field or ""

    indexed_entries: List[Tuple[int, str, Dict[str, Any]]] = []
    buckets: Dict[str, List[int]] = {}
    for idx, entry in enumerate(raw_items):
        if not isinstance(entry, dict):
            continue
        key = str(entry.get(id_field) or entry.get(name_field) or f"item_{idx}")
        indexed_entries.append((idx, key, entry))
        buckets.setdefault(key, []).append(idx)

    new_list: List[Any] = []
    used_indices = set()
    for upd in tasks_payload:
        if not isinstance(upd, dict):
            continue
        uid = str(upd.get("id") or upd.get("name") or "").strip()
        if not uid or uid not in buckets:
            continue
        cand_indices = [i for i in buckets[uid] if i not in used_indices]
        if not cand_indices:
            continue
        target_idx = cand_indices[0]
        used_indices.add(target_idx)
        orig = dict(raw_items[target_idx])
        if "enabled" in upd:
            en = bool(upd["enabled"])
            orig[enabled_field] = en
            if extra_map_field and isinstance(orig.get(extra_map_field), dict):
                ctrl_map = dict(orig[extra_map_field])
                if controller_name:
                    if controller_name in ctrl_map:
                        ctrl_map[controller_name] = en
                else:
                    for ck in list(ctrl_map.keys()):
                        if isinstance(ctrl_map[ck], bool):
                            ctrl_map[ck] = en
                orig[extra_map_field] = ctrl_map
        new_list.append(orig)

    # 保留 payload 未覆盖到的尾部原条目，防止静默丢项或同名误删
    for idx, entry in enumerate(raw_items):
        if idx not in used_indices:
            new_list.append(entry)
    return new_list


def apply_task_sequence_update(
    spec: Any,
    root_dir: str,
    tasks_payload: List[Dict[str, Any]],
    instance_id: str = "",
    sequence_key: str = "",
    set_active: bool = False,
) -> Dict[str, Any]:
    """将更新后的任务启用状态与排序外科手术式写回目标工具配置文件"""
    if not root_dir or not os.path.isdir(root_dir):
        return {"success": False, "error": "工具根目录不存在，无法写回配置"}

    seq_spec, instances, chosen_id, _, rel_path, _, err = _pick_sequence_spec(
        spec, root_dir, sequence_key=sequence_key, instance_id=instance_id
    )
    if not seq_spec or err or not rel_path:
        return {"success": False, "error": err or "未找到目标任务序列配置文件"}

    abs_p = resolve_safe_tool_path(root_dir, rel_path)
    fmt = normalize_format(seq_spec.format, abs_p)
    try:
        data, _ = read_structured_file(abs_p, fmt)
    except Exception as exc:
        return {"success": False, "error": f"读取原配置文件失败: {exc}"}

    if not isinstance(data, dict):
        return {"success": False, "error": f"配置文件顶层必须为对象映射: {rel_path}"}

    target_container: Dict[str, Any] = data
    controller_name = ""
    mode = (seq_spec.instance_mode or "single").lower()
    if mode == "embedded_list":
        raw_instances = read_dotted_value(data, seq_spec.instances_path or "instances", [])
        if not isinstance(raw_instances, list):
            return {"success": False, "error": "配置中未找到实例数组"}
        id_f = seq_spec.instance_id_field or "id"
        matched = next(
            (x for x in raw_instances if isinstance(x, dict) and str(x.get(id_f)) == chosen_id),
            None,
        )
        if matched is None:
            return {"success": False, "error": f"未找到指定实例: {chosen_id}"}
        target_container = matched
        if seq_spec.controller_field:
            controller_name = str(matched.get(seq_spec.controller_field) or "")
        if set_active:
            if seq_spec.active_instance_id_path:
                write_dotted_value(data, seq_spec.active_instance_id_path, chosen_id)
            if seq_spec.fallback_active_id_path:
                write_dotted_value(data, seq_spec.fallback_active_id_path, chosen_id)

    storage_mode = (seq_spec.storage_mode or "object_list").lower()
    if storage_mode == "split_order_and_enabled":
        orig_order = read_dotted_value(target_container, seq_spec.order_path or "app_order", [])
        orig_enabled = read_dotted_value(target_container, seq_spec.enabled_list_path or "app_run_list", [])
        orig_order_ids = [str(x) for x in orig_order] if isinstance(orig_order, list) else []
        orig_enabled_set = set(str(x) for x in orig_enabled) if isinstance(orig_enabled, list) else set()

        new_order: List[str] = []
        enabled_map: Dict[str, bool] = {}
        for upd in tasks_payload:
            if not isinstance(upd, dict):
                continue
            uid = str(upd.get("id") or upd.get("name") or "").strip()
            if not uid or uid in enabled_map:
                continue
            new_order.append(uid)
            enabled_map[uid] = bool(upd["enabled"]) if "enabled" in upd else (uid in orig_enabled_set)

        for oid in orig_order_ids:
            if oid not in enabled_map:
                new_order.append(oid)
                enabled_map[oid] = oid in orig_enabled_set

        new_enabled = [tid for tid in new_order if enabled_map.get(tid)]
        write_dotted_value(target_container, seq_spec.order_path or "app_order", new_order)
        write_dotted_value(target_container, seq_spec.enabled_list_path or "app_run_list", new_enabled)
    else:
        items_path = seq_spec.items_path or "tasks"
        raw_items = read_dotted_value(target_container, items_path, [])
        if not isinstance(raw_items, list):
            return {"success": False, "error": f"配置中路径 [{items_path}] 不是列表结构"}
        updated_items = _apply_updates_to_object_list(
            raw_items, tasks_payload, seq_spec, controller_name=controller_name
        )
        write_dotted_value(target_container, items_path, updated_items)

    touched_files: List[str] = []
    orig_primary_bytes: Optional[bytes] = None
    try:
        if os.path.isfile(abs_p):
            with open(abs_p, "rb") as orig_f:
                orig_primary_bytes = orig_f.read()
        write_structured_file_atomic(abs_p, fmt, data)
        touched_files.append(rel_path)

        if set_active and mode == "index_file" and seq_spec.index_path and seq_spec.instance_active_field:
            abs_idx = resolve_safe_tool_path(root_dir, seq_spec.index_path)
            if os.path.isfile(abs_idx):
                idx_fmt = normalize_format(seq_spec.format, abs_idx)
                idx_data, _ = read_structured_file(abs_idx, idx_fmt)
                raw_list = read_dotted_value(idx_data, seq_spec.instances_path or "instance_list", [])
                if isinstance(raw_list, list):
                    id_f = seq_spec.instance_id_field or "idx"
                    act_f = seq_spec.instance_active_field
                    for entry in raw_list:
                        if isinstance(entry, dict):
                            entry[act_f] = str(entry.get(id_f)) == chosen_id
                    write_structured_file_atomic(abs_idx, idx_fmt, idx_data)
                    touched_files.append(seq_spec.index_path)
    except Exception as exc:
        if orig_primary_bytes is not None and rel_path in touched_files:
            try:
                write_bytes_atomic(abs_p, orig_primary_bytes)
            except Exception:
                pass
        return {"success": False, "error": f"写回配置文件失败: {exc}"}

    refreshed = probe_task_sequence(spec, root_dir, instance_id=chosen_id, sequence_key=seq_spec.key)
    return {
        "success": True,
        "touched_files": touched_files,
        "instance_id": chosen_id,
        "sequence_key": seq_spec.key,
        "sequence": refreshed,
    }


def probe_config_files(spec: Any, root_dir: str) -> List[Dict[str, Any]]:
    """巡检适配器声明的所有 config_files 槽位（存在性、格式合法性、大小）"""
    results: List[Dict[str, Any]] = []
    for cf in getattr(spec.config_schema, "config_files", []) or []:
        entry: Dict[str, Any] = {
            "key": cf.key,
            "label": cf.label or cf.key,
            "path": cf.path,
            "format": normalize_format(cf.format, cf.path),
            "exists": False,
            "valid": False,
            "size_bytes": 0,
            "error": "",
        }
        if not root_dir or not os.path.isdir(root_dir):
            entry["error"] = "工具根目录未绑定"
            results.append(entry)
            continue
        try:
            abs_p = resolve_safe_tool_path(root_dir, cf.path)
            if not os.path.isfile(abs_p):
                entry["error"] = "文件不存在"
                results.append(entry)
                continue
            entry["exists"] = True
            entry["size_bytes"] = os.path.getsize(abs_p)
            read_structured_file(abs_p, entry["format"])
            entry["valid"] = True
        except Exception as exc:
            entry["error"] = str(exc)
        results.append(entry)
    return results


def read_config_file_slot(spec: Any, root_dir: str, key: str) -> Dict[str, Any]:
    cf = next((c for c in (spec.config_schema.config_files or []) if c.key == key), None)
    if not cf:
        return {"success": False, "error": f"未声明配置文件槽位: {key}"}
    if not root_dir or not os.path.isdir(root_dir):
        return {"success": False, "error": "工具根目录未绑定或不存在"}
    try:
        abs_p = resolve_safe_tool_path(root_dir, cf.path)
        if not os.path.isfile(abs_p):
            return {"success": False, "error": f"配置文件不存在: {cf.path}", "path": cf.path}
        fmt = normalize_format(cf.format, abs_p)
        parsed, raw_text = read_structured_file(abs_p, fmt)
        return {
            "success": True,
            "key": cf.key,
            "label": cf.label or cf.key,
            "path": cf.path,
            "format": fmt,
            "content": parsed,
            "raw_text": raw_text,
        }
    except Exception as exc:
        return {"success": False, "error": f"读取或解析配置失败: {exc}"}


def write_config_file_slot(
    spec: Any,
    root_dir: str,
    key: str,
    content: Any = None,
    raw_text: Optional[str] = None,
) -> Dict[str, Any]:
    if not getattr(spec.config_schema, "supports_schema_edit", False):
        return {"success": False, "error": f"适配器 [{spec.name}] 未开启配置文件写入权限 (supports_schema_edit: false)"}
    cf = next((c for c in (spec.config_schema.config_files or []) if c.key == key), None)
    if not cf:
        return {"success": False, "error": f"未声明配置文件槽位: {key}"}
    if not root_dir or not os.path.isdir(root_dir):
        return {"success": False, "error": "工具根目录未绑定或不存在"}
    try:
        abs_p = resolve_safe_tool_path(root_dir, cf.path)
        fmt = normalize_format(cf.format, abs_p)
        if raw_text is not None:
            parsed = parse_config_text(raw_text, fmt)
            if fmt == "text":
                write_bytes_atomic(abs_p, raw_text.encode("utf-8"))
                written_text = raw_text
            else:
                written_text = write_structured_file_atomic(abs_p, fmt, parsed)
        else:
            parsed = content
            written_text = write_structured_file_atomic(abs_p, fmt, parsed)
        return {
            "success": True,
            "key": cf.key,
            "path": cf.path,
            "format": fmt,
            "content": parsed,
            "raw_text": written_text,
        }
    except Exception as exc:
        return {"success": False, "error": f"校验或写回配置失败: {exc}"}

