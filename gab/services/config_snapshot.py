# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 第三方工具配置快照备份与自动还原服务 (Config Snapshot Service)

核心职责：
1. 运行前临时配置覆写保护：在写入临时任务序列前，将目标配置文件按原始字节 Base64 持久化快照至 data/config_snapshots/。
2. 保证还原：无论任务正常完成、异常失败、看门狗强杀还是用户手动中止，finally 阶段必将原始字节无损写回。
3. 崩溃自愈：GAB 启动时自动扫描残留的 active 临时覆写快照并立即还原，防止断电或强退污染用户本地配置。
4. 手动编辑留档：在 GAB 内永久修改工具原生配置时自动留存备份快照，支持随时查看与一键回滚。
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from gab.adapters.config_engine import (
    apply_task_sequence_update,
    resolve_safe_tool_path,
    resolve_touched_files_for_sequence,
    write_bytes_atomic,
)
from gab.core.config import DATA_DIR
from gab.core.win_utils import resolve_tool_root_dir

SNAPSHOT_DIR = DATA_DIR / "config_snapshots"
MAX_MANUAL_BACKUPS_PER_TOOL = 10


class ConfigSnapshotService:
    """线程安全且具备持久化崩溃恢复能力的外部配置快照管理器"""

    def __init__(self, snapshot_dir: Optional[Path] = None):
        self._lock = threading.RLock()
        self.snapshot_dir: Path = snapshot_dir or SNAPSHOT_DIR

    def _ensure_dir(self) -> Path:
        self.snapshot_dir.mkdir(parents=True, exist_ok=True)
        return self.snapshot_dir

    def _manifest_path(self, snapshot_id: str) -> Path:
        safe_id = "".join(ch for ch in snapshot_id if ch.isalnum() or ch in ("_", "-"))
        return self._ensure_dir() / f"{safe_id}.json"

    def create_snapshot(
        self,
        tool_id: str,
        root_dir: str,
        rel_paths: List[str],
        kind: str = "override",
        note: str = "",
    ) -> Dict[str, Any]:
        """按原始字节捕获目标配置文件快照并持久化清单"""
        root_dir = resolve_tool_root_dir(root_dir)
        if not root_dir or not os.path.isdir(root_dir):
            return {"success": False, "error": "工具根目录不存在，无法创建配置快照"}

        unique_rels = [p for p in dict.fromkeys(rel_paths) if p]
        if not unique_rels:
            return {"success": False, "error": "未指定需要备份的目标配置文件"}

        with self._lock:
            files_record: List[Dict[str, Any]] = []
            for rel in unique_rels:
                try:
                    abs_p = resolve_safe_tool_path(root_dir, rel)
                except ValueError as exc:
                    return {"success": False, "error": str(exc)}

                existed = os.path.isfile(abs_p)
                content_b64 = ""
                if existed:
                    with open(abs_p, "rb") as f:
                        content_b64 = base64.b64encode(f.read()).decode("ascii")
                files_record.append({
                    "rel_path": rel,
                    "abs_path": abs_p,
                    "existed": existed,
                    "content_b64": content_b64,
                })

            ts = datetime.now().strftime("%Y%m%d_%H%M%S")
            snapshot_id = f"snap_{ts}_{uuid.uuid4().hex[:6]}"
            manifest = {
                "snapshot_id": snapshot_id,
                "tool_id": tool_id,
                "root_dir": os.path.abspath(root_dir),
                "kind": kind,
                "status": "active" if kind == "override" else "saved",
                "note": note,
                "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                "files": files_record,
            }

            m_path = self._manifest_path(snapshot_id)
            write_bytes_atomic(str(m_path), json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))
            if kind == "manual_backup":
                self._prune_manual_backups(tool_id)

        return {"success": True, "snapshot_id": snapshot_id, "manifest": manifest}

    def _prune_manual_backups(self, tool_id: str) -> None:
        s_dir = self._ensure_dir()
        items: List[tuple[float, Path]] = []
        for p in s_dir.glob("snap_*.json"):
            try:
                data = json.loads(p.read_text(encoding="utf-8"))
                if data.get("tool_id") == tool_id and data.get("kind") == "manual_backup":
                    items.append((p.stat().st_mtime, p))
            except Exception:
                continue
        items.sort(key=lambda x: x[0], reverse=True)
        for _, old_p in items[MAX_MANUAL_BACKUPS_PER_TOOL:]:
            try:
                old_p.unlink(missing_ok=True)
            except Exception:
                pass

    def restore_snapshot(
        self,
        snapshot_id: str,
        delete_after: Optional[bool] = None,
        expected_tool_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """根据快照清单按原字节写回还原，默认清理临时覆写型快照文件"""
        with self._lock:
            m_path = self._manifest_path(snapshot_id)
            if not m_path.is_file():
                return {"success": False, "error": f"未找到配置快照: {snapshot_id}"}
            try:
                manifest = json.loads(m_path.read_text(encoding="utf-8"))
            except Exception as exc:
                return {"success": False, "error": f"读取快照清单失败: {exc}"}

            if expected_tool_id and manifest.get("tool_id") != expected_tool_id:
                return {"success": False, "error": f"快照 {snapshot_id} 不属于当前工具 ({expected_tool_id})"}

            root_dir = manifest.get("root_dir", "")
            restored_files: List[str] = []
            errors: List[str] = []

            for f_rec in manifest.get("files", []):
                rel = f_rec.get("rel_path", "")
                try:
                    abs_p = resolve_safe_tool_path(root_dir, rel) if root_dir and rel else f_rec.get("abs_path", "")
                    if not abs_p:
                        continue
                    if f_rec.get("existed"):
                        raw_bytes = base64.b64decode(f_rec.get("content_b64", ""))
                        write_bytes_atomic(abs_p, raw_bytes)
                    elif os.path.exists(abs_p):
                        os.remove(abs_p)
                    restored_files.append(rel or abs_p)
                except Exception as exc:
                    errors.append(f"{rel}: {exc}")

            if errors:
                return {"success": False, "error": "; ".join(errors), "restored_files": restored_files}

            should_delete = (manifest.get("kind") == "override") if delete_after is None else delete_after
            if should_delete:
                try:
                    m_path.unlink(missing_ok=True)
                except Exception:
                    pass
            else:
                manifest["status"] = "restored"
                manifest["restored_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                write_bytes_atomic(str(m_path), json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))

            return {
                "success": True,
                "snapshot_id": snapshot_id,
                "tool_id": manifest.get("tool_id", ""),
                "restored_files": restored_files,
            }

    MAX_BLACKBOX_FILE_BYTES = 5 * 1024 * 1024

    def capture_blackbox_profile(
        self,
        spec: Any,
        root_dir: str,
        rel_paths: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """捕获工具当前磁盘配置文件为卡片黑盒模板（只读磁盘，不改工具文件）"""
        root_dir = resolve_tool_root_dir(root_dir)
        if not root_dir or not os.path.isdir(root_dir):
            return {"success": False, "error": "工具根目录不存在，无法捕获黑盒配置模板"}

        raw_candidates = rel_paths or [
            str(getattr(cf, "path", "")) for cf in (getattr(getattr(spec, "config_schema", None), "config_files", None) or [])
        ]
        unique_rels = list(dict.fromkeys(p.strip().replace("\\", "/") for p in raw_candidates if p.strip()))
        if not unique_rels:
            return {"success": False, "error": "未指定需要捕获的配置文件相对路径"}

        captured_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        files_out: List[Dict[str, Any]] = []
        for rel in unique_rels:
            try:
                abs_p = resolve_safe_tool_path(root_dir, rel)
            except ValueError as exc:
                return {"success": False, "error": str(exc)}
            if not os.path.isfile(abs_p):
                return {"success": False, "error": f"配置文件不存在: {rel}"}
            try:
                raw_bytes = Path(abs_p).read_bytes()
            except OSError as exc:
                return {"success": False, "error": f"读取配置文件失败 ({rel}): {exc}"}
            if len(raw_bytes) > self.MAX_BLACKBOX_FILE_BYTES:
                return {"success": False, "error": f"文件超出黑盒模板单文件上限 (5MB): {rel}"}
            files_out.append({
                "rel_path": rel,
                "content_b64": base64.b64encode(raw_bytes).decode("ascii"),
                "sha256": hashlib.sha256(raw_bytes).hexdigest(),
                "size_bytes": len(raw_bytes),
                "captured_at": captured_at,
            })
        return {"success": True, "files": files_out}

    @staticmethod
    def inspect_blackbox_profile_status(
        root_dir: str,
        profile_files: Optional[List[Dict[str, Any]]],
    ) -> List[Dict[str, Any]]:
        """只读比对卡片黑盒模板与当前磁盘文件 sha256 差异状态"""
        root_dir = resolve_tool_root_dir(root_dir)
        items: List[Dict[str, Any]] = []
        has_root = bool(root_dir and os.path.isdir(root_dir))
        for rec in (profile_files or []):
            rel = str(rec.get("rel_path") or "").strip() if isinstance(rec, dict) else ""
            if not rel:
                continue
            expected_sha = str(rec.get("sha256") or "")
            status = "no_root"
            if has_root:
                try:
                    abs_p = resolve_safe_tool_path(root_dir, rel)
                    if not os.path.isfile(abs_p):
                        status = "missing"
                    else:
                        disk_sha = hashlib.sha256(Path(abs_p).read_bytes()).hexdigest()
                        status = "matched" if expected_sha and disk_sha == expected_sha else "modified"
                except ValueError:
                    status = "invalid_path"
                except Exception:
                    status = "error"
            items.append({
                "rel_path": rel,
                "size_bytes": int(rec.get("size_bytes") or 0),
                "captured_at": str(rec.get("captured_at") or ""),
                "status": status,
            })
        return items

    def _apply_blackbox_override(self, tool_id: str, root_dir: str, profile_files: List[Dict[str, Any]]) -> Dict[str, Any]:
        """运行前快照当前磁盘文件并写入卡片黑盒模板，失败自动回滚"""
        pairs: List[tuple[str, str, bytes]] = []
        for rec in profile_files:
            rel = str(rec.get("rel_path") or "").strip() if isinstance(rec, dict) else ""
            if not rel:
                continue
            try:
                abs_p = resolve_safe_tool_path(root_dir, rel)
                raw = base64.b64decode(str(rec.get("content_b64") or "").encode("ascii"), validate=True)
                pairs.append((rel, abs_p, raw))
            except Exception as exc:
                return {"success": False, "error": f"黑盒模板文件校验失败 ({rel}): {exc}"}
        if not pairs:
            return {"success": False, "error": "黑盒模板为空，未包含有效配置文件"}

        rel_paths = [p[0] for p in pairs]
        with self._lock:
            snap = self.create_snapshot(tool_id=tool_id, root_dir=root_dir, rel_paths=rel_paths, kind="override", note="黑盒配置模板运行前快照")
            if not snap.get("success"):
                return snap
            snapshot_id = snap["snapshot_id"]
            try:
                for _, abs_p, raw in pairs:
                    write_bytes_atomic(abs_p, raw)
            except Exception as exc:
                self.restore_snapshot(snapshot_id, delete_after=True)
                return {"success": False, "error": f"写入黑盒模板失败: {exc}"}
        return {"success": True, "snapshot_id": snapshot_id, "touched_files": rel_paths, "mode": "blackbox"}

    def apply_temporary_override(
        self,
        spec: Any,
        tool: Any,
        override_payload: Dict[str, Any],
    ) -> Dict[str, Any]:
        """创建运行前快照并写入临时配置覆写（结构化序列或黑盒模板），失败时自动回滚"""
        tool_id = getattr(tool, "id", "") or ""
        root_dir = resolve_tool_root_dir(getattr(tool, "root_dir", "") or "")
        if not root_dir or not os.path.isdir(root_dir):
            return {"success": False, "error": "工具根目录不存在，无法执行临时配置覆写"}

        mode = str(override_payload.get("mode") or "sequence").strip().lower()
        if mode == "blackbox":
            profile_files = list(override_payload.get("blackbox_profile_files") or [])
            return self._apply_blackbox_override(tool_id, root_dir, profile_files)

        instance_id = str(override_payload.get("instance_id") or "").strip()
        sequence_key = str(override_payload.get("sequence_key") or "").strip()
        tasks_payload = list(override_payload.get("tasks") or [])
        set_active = bool(override_payload.get("set_active", bool(instance_id)))

        touched = resolve_touched_files_for_sequence(
            spec,
            root_dir,
            instance_id=instance_id,
            sequence_key=sequence_key,
            set_active=set_active,
        )
        if not touched:
            return {"success": False, "error": "未能定位到需要临时覆写的工具配置文件"}

        aux_pairs: List[tuple[str, str, bytes]] = []
        if mode == "composite":
            seq_norm_set = {p.replace("\\", "/").strip().lower() for p in touched}
            for rec in list(override_payload.get("blackbox_profile_files") or []):
                rel = str(rec.get("rel_path") or "").strip() if isinstance(rec, dict) else ""
                if not rel:
                    continue
                if rel.replace("\\", "/").lower() in seq_norm_set:
                    # 主序列文件始终由结构化任务补丁接管，跳过同名黑盒覆写避免冲突
                    continue
                try:
                    abs_p = resolve_safe_tool_path(root_dir, rel)
                    raw = base64.b64decode(
                        str(rec.get("content_b64") or "").encode("ascii"),
                        validate=True,
                    )
                    aux_pairs.append((rel, abs_p, raw))
                except Exception as exc:
                    return {"success": False, "error": f"附属配置模板校验失败 ({rel}): {exc}"}

        all_snapshot_paths: List[str] = list(touched)
        for rel, _, _ in aux_pairs:
            if rel not in all_snapshot_paths:
                all_snapshot_paths.append(rel)

        with self._lock:
            snap_note = (
                f"临时任务序列+附属配置覆写 (实例: {instance_id or '当前'})"
                if aux_pairs
                else f"临时序列覆写 (实例: {instance_id or '当前'})"
            )
            snap = self.create_snapshot(
                tool_id=tool_id,
                root_dir=root_dir,
                rel_paths=all_snapshot_paths,
                kind="override",
                note=snap_note,
            )
            if not snap.get("success"):
                return snap

            snapshot_id = snap["snapshot_id"]
            try:
                for _, abs_p, raw in aux_pairs:
                    write_bytes_atomic(abs_p, raw)
            except Exception as exc:
                self.restore_snapshot(snapshot_id, delete_after=True)
                return {"success": False, "error": f"写入附属临时配置失败: {exc}"}

            upd = apply_task_sequence_update(
                spec,
                root_dir,
                tasks_payload=tasks_payload,
                instance_id=instance_id,
                sequence_key=sequence_key,
                set_active=set_active,
            )
            if not upd.get("success"):
                self.restore_snapshot(snapshot_id, delete_after=True)
                return {"success": False, "error": upd.get("error", "写入临时配置失败")}

        merged_touched: List[str] = list(upd.get("touched_files", touched))
        for rel, _, _ in aux_pairs:
            if rel not in merged_touched:
                merged_touched.append(rel)

        return {
            "success": True,
            "snapshot_id": snapshot_id,
            "touched_files": merged_touched,
            "instance_id": upd.get("instance_id", instance_id),
            "mode": "composite" if aux_pairs else "sequence",
        }

    def restore_all_stale_snapshots(
        self,
        emit_log: Optional[Callable[[str, str], None]] = None,
    ) -> List[Dict[str, Any]]:
        """启动阶段巡检并还原上次异常退出遗留的 active 临时配置快照"""
        results: List[Dict[str, Any]] = []
        s_dir = self._ensure_dir()
        for p in sorted(s_dir.glob("snap_*.json")):
            try:
                manifest = json.loads(p.read_text(encoding="utf-8"))
            except Exception:
                continue
            if manifest.get("kind") == "override" and manifest.get("status") == "active":
                sid = manifest.get("snapshot_id") or p.stem
                tid = manifest.get("tool_id") or "system"
                res = self.restore_snapshot(sid, delete_after=True)
                results.append(res)
                if emit_log:
                    if res.get("success"):
                        files_txt = ", ".join(res.get("restored_files", []))
                        emit_log(f"[配置快照自愈] 检测到遗留临时覆写快照 ({sid})，已自动还原: {files_txt}", tid)
                    else:
                        emit_log(f"[配置快照自愈] 还原快照 ({sid}) 失败: {res.get('error')}", tid)
        return results

    def list_snapshots(self, tool_id: str = "") -> List[Dict[str, Any]]:
        """列出配置备份快照摘要（不含大体积 Base64 正文）"""
        s_dir = self._ensure_dir()
        items: List[Dict[str, Any]] = []
        with self._lock:
            for p in s_dir.glob("snap_*.json"):
                try:
                    data = json.loads(p.read_text(encoding="utf-8"))
                except Exception:
                    continue
                if tool_id and data.get("tool_id") != tool_id:
                    continue
                items.append({
                    "snapshot_id": data.get("snapshot_id", p.stem),
                    "tool_id": data.get("tool_id", ""),
                    "kind": data.get("kind", "manual_backup"),
                    "status": data.get("status", "saved"),
                    "note": data.get("note", ""),
                    "created_at": data.get("created_at", ""),
                    "restored_at": data.get("restored_at", ""),
                    "files": [f.get("rel_path", "") for f in data.get("files", [])],
                })
        items.sort(key=lambda x: x.get("created_at", ""), reverse=True)
        return items


config_snapshot_service = ConfigSnapshotService()

