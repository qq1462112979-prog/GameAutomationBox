# -*- coding: utf-8 -*-
"""
第三方脚本工具自动更新服务 (Auto-Update Service)
基于统一适配器框架探测本地版本，并支持：
1. GitHub Releases API 检测最新版本与资产分析
2. 一键全自动下载 GitHub Release 资产 (支持代理与国内高速镜像加速)
3. 进程防占用排查与优雅退出
4. 用户配置文件安全隔离保护 (更新绝不冲掉已有设置)
5. Git 仓库状态检测与 git pull 更新
6. 调用第三方工具配置的内置更新命令 (builtin_updater_cmd)
"""

import os
import re
import time
import uuid
import shutil
import zipfile
import tempfile
import threading
import subprocess
import urllib.parse
from datetime import datetime, timezone
from typing import Dict, Any, Optional, List, Tuple
import requests
import psutil

from gab.core.models import ToolConfig, UpdateMethod
from gab.core.config import config_manager
from gab.core.win_utils import NO_WINDOW_FLAGS, decode_console_bytes, split_safe_command
from gab.services.runner import runner_service


# 受保护的用户配置目录名称 (在覆盖更新时若本地已有文件坚决保留，不予覆盖)
PRESERVED_DIR_NAMES = {"config", "options", "custom", "user", "cache", "debug", "logs", "saved"}

# 当最新 Release 相对主分支滞后过多 Commit 且距发布已过较长时间时，补充提示 Commit 更新
STALE_RELEASE_MIN_COMMITS = 20
STALE_RELEASE_MIN_DAYS = 14


class UpdaterService:
    """第三方自动化工具版本检测与自动更新服务"""

    def __init__(self):
        self._lock = threading.Lock()
        # 跟踪当前进行中的更新任务: tool_id -> task_status_dict
        self._tasks: Dict[str, Dict[str, Any]] = {}

    # -------------------------------------------------------------------------
    # 网络代理与下载镜像辅助
    # -------------------------------------------------------------------------
    @staticmethod
    def get_network_config() -> Dict[str, Any]:
        """获取当前配置的网络代理与 GitHub 加速镜像前缀"""
        settings = config_manager.config.settings
        http_proxy = getattr(settings, "http_proxy", "").strip()
        if http_proxy and "://" not in http_proxy:
            http_proxy = f"http://{http_proxy}"
        mirror_prefix = getattr(settings, "github_proxy_prefix", "https://ghfast.top/").strip()
        if mirror_prefix and not mirror_prefix.endswith("/"):
            mirror_prefix += "/"
        proxies = {}
        if http_proxy:
            proxies = {"http": http_proxy, "https": http_proxy}
        return {
            "proxies": proxies,
            "mirror_prefix": mirror_prefix
        }

    # -------------------------------------------------------------------------
    # 资产匹配算法 (Windows 桌面平台优化)
    # -------------------------------------------------------------------------
    @staticmethod
    def select_best_windows_asset(assets: List[Dict[str, Any]], tool_name: str = "") -> Optional[Dict[str, Any]]:
        """从 Release 资源列表中智能匹配最适合 Windows 系统的压缩包资产"""
        if not assets:
            return None

        # 严格排除非 Windows 平台/架构
        exclude_kw = [
            ".apk", "android", "arm64", "armv7", "aarch64", 
            "linux", "macos", "darwin", ".deb", ".rpm", ".dmg", ".pkg", ".appimage"
        ]

        candidates = []
        for a in assets:
            name = (a.get("name") or "").lower()
            if any(ex in name for ex in exclude_kw):
                continue
            if name.endswith(".zip"):
                candidates.append(a)

        if not candidates:
            return None

        # 评分模型
        def score_asset(asset: Dict[str, Any]) -> int:
            score = 0
            name = (asset.get("name") or "").lower()
            clean_tool = re.sub(r"[^a-zA-Z0-9]", "", tool_name.lower())
            clean_name = re.sub(r"[^a-zA-Z0-9]", "", name)

            if "win" in name or "windows" in name:
                score += 50
            if "x86_64" in name or "x64" in name:
                score += 30
            if name.endswith(".zip"):
                score += 20
            elif name.endswith(".7z"):
                score += 10

            if clean_tool and clean_tool in clean_name:
                score += 40

            # 排除带 debug / symbols 符号包
            if "debug" in name or "symbols" in name:
                score -= 100

            return score

        candidates.sort(key=score_asset, reverse=True)
        return candidates[0]

    # -------------------------------------------------------------------------
    # 进程占用排查与清理
    # -------------------------------------------------------------------------
    @staticmethod
    def release_dir_occupations(root_dir: str, tool_name: str) -> None:
        """扫描并尝试终止占用目标根目录的所有运行中子进程，避免文件锁导致覆盖失败"""
        if not root_dir or not os.path.exists(root_dir):
            return

        norm_root = os.path.normcase(os.path.abspath(root_dir)).rstrip("\\/")
        root_prefix = norm_root + os.sep
        for p in psutil.process_iter(['pid', 'name', 'exe']):
            try:
                exe = p.info.get('exe')
                if exe:
                    norm_exe = os.path.normcase(os.path.abspath(exe))
                    if norm_exe == norm_root or norm_exe.startswith(root_prefix):
                        pid = p.info.get('pid')
                        pname = p.info.get('name')
                        runner_service.emit_system_log(
                            f"[{tool_name}] 正在安全终止占用目录的旧进程: {pname} (PID={pid})..."
                        )
                        p.terminate()
                        try:
                            p.wait(timeout=3)
                        except psutil.TimeoutExpired:
                            p.kill()
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue

    # -------------------------------------------------------------------------
    # 用户个性化配置保护与安全覆盖
    # -------------------------------------------------------------------------
    @staticmethod
    def safe_extract_and_merge(extracted_src_dir: str, target_dir: str, tool_name: str) -> None:
        """
        将解压出的源目录文件同步/覆盖至工具安装目录，严格保护用户现有配置；
        写入过程中若发生异常自动从暂存备份回滚已覆盖文件。
        """
        os.makedirs(target_dir, exist_ok=True)
        backup_dir = tempfile.mkdtemp(prefix="gab_upd_bak_")
        backed_up: List[Tuple[str, str, bool]] = []  # (dst_file, bak_file, existed_before)

        try:
            for root, _dirs, files in os.walk(extracted_src_dir):
                rel_path = os.path.relpath(root, extracted_src_dir)
                target_root = os.path.join(target_dir, rel_path) if rel_path != "." else target_dir
                os.makedirs(target_root, exist_ok=True)

                first_segment = rel_path.split(os.sep)[0].lower() if rel_path != "." else ""
                is_protected_dir = first_segment in PRESERVED_DIR_NAMES

                for f in files:
                    src_file = os.path.join(root, f)
                    dst_file = os.path.join(target_root, f)

                    # 核心保护逻辑：如果处于配置目录下，且本地已存在该文件，则跳过覆盖！
                    if is_protected_dir and os.path.exists(dst_file):
                        continue

                    existed_before = os.path.exists(dst_file)
                    bak_file = ""
                    if existed_before:
                        bak_file = os.path.join(backup_dir, f"bak_{len(backed_up)}")
                        shutil.copy2(dst_file, bak_file)
                        try:
                            os.chmod(dst_file, 0o777)
                        except Exception:
                            pass
                        os.remove(dst_file)
                    shutil.copy2(src_file, dst_file)
                    backed_up.append((dst_file, bak_file, existed_before))
        except Exception as e:
            for dst_file, bak_file, existed_before in reversed(backed_up):
                try:
                    if os.path.exists(dst_file):
                        os.chmod(dst_file, 0o777)
                        os.remove(dst_file)
                    if existed_before and bak_file and os.path.exists(bak_file):
                        shutil.copy2(bak_file, dst_file)
                except Exception:
                    pass
            runner_service.emit_system_log(f"[{tool_name}] 覆盖安装失败并已尝试回滚: {e}")
            raise RuntimeError(f"覆盖文件失败: {e}") from e
        finally:
            shutil.rmtree(backup_dir, ignore_errors=True)

    # -------------------------------------------------------------------------
    # 版本号比较与 GitHub 远端探测辅助 (支持 API 限流时自动回退网页端解析)
    # -------------------------------------------------------------------------
    @staticmethod
    def _split_git_describe_version(ver: str) -> Tuple[str, int, str]:
        """解析 git describe 格式 (如 v2.6.1-9-gc2e3865b) -> (基础Tag, 领先提交数, Commit SHA)"""
        cleaned = (ver or "").strip()
        m = re.match(r"^(.+?)-(\d+)-g([0-9a-fA-F]{4,40})(?:-dirty)?$", cleaned)
        if m:
            return m.group(1).strip(), int(m.group(2)), m.group(3).lower()
        return cleaned, 0, ""

    @classmethod
    def _extract_commit_sha(cls, ver: str) -> str:
        """从 git@<sha> 或 git describe 字符串中提取 Commit SHA"""
        cleaned = (ver or "").strip()
        m = re.match(r"^git@([0-9a-fA-F]{4,40})\b", cleaned)
        if m:
            return m.group(1).lower()
        _, _, sha = cls._split_git_describe_version(cleaned)
        return sha

    @staticmethod
    def _is_same_commit(local_sha: str, remote_sha: str) -> bool:
        """基于前缀比对两个短/长 Commit SHA 是否指向同一提交（兼容 7/8 位短哈希差异）"""
        a = (local_sha or "").strip().lower()
        b = (remote_sha or "").strip().lower()
        if not a or not b:
            return False
        if min(len(a), len(b)) >= 7:
            return a.startswith(b) or b.startswith(a)
        return a == b

    @classmethod
    def _is_newer_version(cls, current_ver: str, latest_ver: str) -> bool:
        """比较本地版本与远端版本，判断远端是否为更新版本"""
        cur = (current_ver or "").strip()
        lat = (latest_ver or "").strip()
        if not cur or cur in ("未知", "待导入目录检测") or not lat or lat == "未知":
            return False

        # 若本地仅为无 Tag 的纯 Commit Hash (git@<sha>)
        if cur.startswith("git@"):
            if lat.startswith("git@"):
                return not cls._is_same_commit(cls._extract_commit_sha(cur), cls._extract_commit_sha(lat))
            # 远端存在正式 Release，而本地仅停留在无 Tag Commit 时，判定需要更新
            return True

        # 若本地为 git describe（如 v2.6.1-9-gc2e3865b），先还原到其所基于的 Tag 再与 Release 比较
        cur_base, _, _ = cls._split_git_describe_version(cur)

        def _parse_semver(v: str) -> Optional[Tuple[Tuple[int, ...], str]]:
            m = re.match(r"^v?(\d+(?:\.\d+)*)(.*)$", v, re.IGNORECASE)
            if not m:
                return None
            nums = tuple(int(x) for x in m.group(1).split("."))
            suffix = m.group(2).strip()
            return nums, suffix

        c_parsed = _parse_semver(cur_base)
        l_parsed = _parse_semver(lat)
        if c_parsed is not None and l_parsed is not None:
            c_nums, c_suf = c_parsed
            l_nums, l_suf = l_parsed
            max_len = max(len(c_nums), len(l_nums))
            c_pad = c_nums + (0,) * (max_len - len(c_nums))
            l_pad = l_nums + (0,) * (max_len - len(l_nums))
            if l_pad != c_pad:
                return l_pad > c_pad
            # 主版本号相同：正式版 (无后缀) 高于预发布版 (带 -alpha/-beta 等)
            if c_suf and not l_suf:
                return True
            if not c_suf and l_suf:
                return False
            return l_suf != c_suf

        return lat.lstrip("vV") != cur_base.lstrip("vV")

    @staticmethod
    def _github_get(
        url: str,
        headers: Dict[str, str],
        proxies: Dict[str, str],
        timeout: int = 10,
        allow_redirects: bool = True,
    ) -> requests.Response:
        """执行 GitHub GET 请求；若代理连接失败则自动尝试直连一次"""
        try:
            return requests.get(
                url,
                headers=headers,
                timeout=timeout,
                proxies=proxies,
                allow_redirects=allow_redirects,
            )
        except requests.exceptions.ProxyError:
            if proxies:
                return requests.get(
                    url,
                    headers=headers,
                    timeout=timeout,
                    allow_redirects=allow_redirects,
                )
            raise

    def _fetch_latest_github_release(self, repo: str, net_cfg: Dict[str, Any]) -> Dict[str, Any]:
        """
        获取 GitHub 仓库最新 Release 信息与资产列表：
        1. 优先请求 GitHub REST API (/releases/latest)
        2. 若遭遇 API 限流 (403/429) 或异常，自动回退至网页端重定向 (/releases/latest -> /releases/tag/<tag>)
           并拉取 /releases/expanded_assets/<tag> 解析资产下载链接（无 60 次/小时 IP 限流）
        """
        proxies = net_cfg.get("proxies") or {}
        api_headers = {"Accept": "application/vnd.github.v3+json", "User-Agent": "GameAutomationBox/1.0"}
        web_headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) GameAutomationBox/1.0"}

        api_url = f"https://api.github.com/repos/{repo}/releases/latest"
        api_error = ""
        try:
            resp = self._github_get(api_url, api_headers, proxies, timeout=8)
            if resp.status_code == 200:
                data = resp.json()
                tag_name = data.get("tag_name") or data.get("name") or ""
                if tag_name:
                    return {
                        "found": True,
                        "no_releases": False,
                        "source": "api",
                        "tag_name": tag_name,
                        "release_url": data.get("html_url", f"https://github.com/{repo}/releases/tag/{tag_name}"),
                        "release_notes": (data.get("body") or "")[:600],
                        "published_at": data.get("published_at") or "",
                        "assets": data.get("assets", []),
                        "error": "",
                    }
            else:
                api_error = f"GitHub API HTTP {resp.status_code}"
        except Exception as e:
            api_error = str(e)

        # 回退至 GitHub 网页端 /releases/latest 重定向 + /releases/expanded_assets/<tag>
        web_latest_url = f"https://github.com/{repo}/releases/latest"
        try:
            w_resp = self._github_get(web_latest_url, web_headers, proxies, timeout=10, allow_redirects=False)
            tag_name = ""
            if w_resp.status_code in (301, 302, 303, 307, 308):
                loc = w_resp.headers.get("location", "")
                if "/releases/tag/" in loc:
                    raw_tag = loc.split("/releases/tag/")[-1].split("?")[0].split("#")[0].strip("/")
                    tag_name = urllib.parse.unquote(raw_tag)
                elif loc.rstrip("/").endswith("/releases"):
                    return {"found": False, "no_releases": True, "error": ""}
            elif w_resp.status_code == 404:
                return {"found": False, "no_releases": True, "error": ""}
            elif w_resp.status_code == 200:
                m = re.search(rf"/{re.escape(repo)}/releases/tag/([^\x22\s<>?#]+)", w_resp.text)
                if m:
                    tag_name = urllib.parse.unquote(m.group(1).strip("/"))
                else:
                    return {"found": False, "no_releases": True, "error": ""}

            if not tag_name:
                return {
                    "found": False,
                    "no_releases": False,
                    "error": api_error or f"网页端检测返回 HTTP {w_resp.status_code}",
                }

            # 拉取该 tag 的完整资产片段 HTML
            assets: List[Dict[str, Any]] = []
            encoded_tag = urllib.parse.quote(tag_name, safe="")
            assets_url = f"https://github.com/{repo}/releases/expanded_assets/{encoded_tag}"
            try:
                a_resp = self._github_get(assets_url, web_headers, proxies, timeout=10)
                if a_resp.status_code == 200:
                    seen_urls = set()
                    pattern = rf'href="(/[^"]+/releases/download/[^"]+)"'
                    for href in re.findall(pattern, a_resp.text):
                        full_url = f"https://github.com{href}"
                        if full_url in seen_urls:
                            continue
                        seen_urls.add(full_url)
                        fname = urllib.parse.unquote(href.split("/")[-1].split("?")[0])
                        assets.append({
                            "name": fname,
                            "browser_download_url": full_url,
                            "size": 0,
                        })
            except Exception:
                pass

            return {
                "found": True,
                "no_releases": False,
                "source": "web",
                "tag_name": tag_name,
                "release_url": f"https://github.com/{repo}/releases/tag/{tag_name}",
                "release_notes": "",
                "published_at": "",
                "assets": assets,
                "error": "",
            }
        except Exception as e:
            err_detail = f"{api_error}; 网页回退失败: {e}" if api_error else str(e)
            return {"found": False, "no_releases": False, "error": err_detail}

    def _fetch_latest_github_commit(self, repo: str, net_cfg: Dict[str, Any]) -> Dict[str, Any]:
        """获取无 Release 仓库的最新 Commit（API 限流时自动回退 commits.atom）"""
        proxies = net_cfg.get("proxies") or {}
        api_headers = {"Accept": "application/vnd.github.v3+json", "User-Agent": "GameAutomationBox/1.0"}
        commits_url = f"https://api.github.com/repos/{repo}/commits?per_page=1"
        try:
            c_resp = self._github_get(commits_url, api_headers, proxies, timeout=8)
            if c_resp.status_code == 200 and isinstance(c_resp.json(), list) and c_resp.json():
                latest_c = c_resp.json()[0]
                sha = (latest_c.get("sha") or "")[:7]
                msg = latest_c.get("commit", {}).get("message", "").splitlines()[0]
                if sha:
                    return {"found": True, "sha": sha, "message": msg, "error": ""}
        except Exception:
            pass

        # 回退至 commits.atom
        atom_url = f"https://github.com/{repo}/commits.atom"
        try:
            a_resp = self._github_get(atom_url, {"User-Agent": "GameAutomationBox/1.0"}, proxies, timeout=10)
            if a_resp.status_code == 200:
                m_sha = re.search(r"Commit/([0-9a-f]{7,40})", a_resp.text)
                if m_sha:
                    sha = m_sha.group(1)[:7]
                    m_title = re.search(r"<entry>.*?<title>\s*(.*?)\s*</title>", a_resp.text, re.DOTALL)
                    msg = m_title.group(1).strip() if m_title else ""
                    return {"found": True, "sha": sha, "message": msg, "error": ""}
        except Exception as e:
            return {"found": False, "error": str(e)}

        return {"found": False, "error": "未能获取仓库 Commit 信息"}

    @staticmethod
    def _calc_age_days(iso_str: str) -> Optional[float]:
        """计算 ISO-8601 时间戳距当前 UTC 经过的天数"""
        raw = (iso_str or "").strip()
        if not raw:
            return None
        try:
            normalized = raw.replace("Z", "+00:00")
            dt = datetime.fromisoformat(normalized)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return max(0.0, (datetime.now(timezone.utc) - dt).total_seconds() / 86400.0)
        except Exception:
            return None

    def _fetch_release_staleness(
        self,
        repo: str,
        tag_name: str,
        branch: str,
        published_at: str,
        net_cfg: Dict[str, Any],
    ) -> Dict[str, Any]:
        """探测最新 Release 相对主分支滞后的 Commit 数与发布距今天数"""
        age_days = self._calc_age_days(published_at)
        if age_days is not None and age_days < STALE_RELEASE_MIN_DAYS:
            return {"commits_since": None, "age_days": age_days}

        proxies = net_cfg.get("proxies") or {}
        web_headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) GameAutomationBox/1.0"}
        encoded_tag = urllib.parse.quote(tag_name, safe="")
        tag_page_url = f"https://github.com/{repo}/releases/tag/{encoded_tag}"
        commits_since: Optional[int] = None

        try:
            resp = self._github_get(tag_page_url, web_headers, proxies, timeout=8)
            if resp.status_code == 200:
                if age_days is None:
                    m_time = re.search(r'<relative-time[^>]+datetime="([^"]+)"', resp.text)
                    if not m_time:
                        m_time = re.search(r'datetime="(\d{4}-\d{2}-\d{2}T[^"]+)"', resp.text)
                    if m_time:
                        age_days = self._calc_age_days(m_time.group(1))
                m_commits = re.search(
                    r'(\d[\d,]*)\s+commits?\s+</a>\s*to\s+[^\n<]+\s+since\s+this\s+release',
                    resp.text,
                    re.IGNORECASE | re.DOTALL,
                )
                if m_commits:
                    commits_since = int(m_commits.group(1).replace(",", ""))
        except Exception:
            pass

        if commits_since is None and (age_days is None or age_days >= STALE_RELEASE_MIN_DAYS):
            api_headers = {"Accept": "application/vnd.github.v3+json", "User-Agent": "GameAutomationBox/1.0"}
            target_branch = urllib.parse.quote((branch or "main").strip() or "main", safe="")
            compare_url = f"https://api.github.com/repos/{repo}/compare/{encoded_tag}...{target_branch}"
            try:
                c_resp = self._github_get(compare_url, api_headers, proxies, timeout=8)
                if c_resp.status_code == 200:
                    commits_since = c_resp.json().get("ahead_by")
            except Exception:
                pass

        return {"commits_since": commits_since, "age_days": age_days}

    # -------------------------------------------------------------------------
    # 版本检测接口
    # -------------------------------------------------------------------------
    def check_tool_update(self, tool: ToolConfig) -> Dict[str, Any]:
        """检测指定工具的本地版本与远端最新版本"""
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        tool.update.last_check_time = now_str

        # 1. 通过统一适配器探测本地版本号
        if tool.root_dir and os.path.exists(tool.root_dir):
            try:
                from gab.adapters.registry import adapter_registry
                ad = adapter_registry.get_adapter(tool.adapter_id)
                detected_ver = ad.probe_version(
                    root_dir=tool.root_dir,
                    exec_path=tool.cli_exec_path or tool.gui_exec_path,
                )
                if detected_ver:
                    tool.update.current_version = detected_ver
            except Exception:
                pass

        # 2. 尝试通过 GitHub (API 优先 + 网页端回退) 查询远端最新版本
        repo = (tool.update.github_repo or "").strip().strip("/")
        release_info: Dict[str, Any] = {
            "has_update": False,
            "current_version": tool.update.current_version,
            "latest_version": tool.update.latest_version,
            "release_url": f"https://github.com/{repo}/releases" if repo else "",
            "release_notes": "",
            "download_assets": [],
            "recommended_asset": None
        }

        if repo:
            net_cfg = self.get_network_config()
            prefer_commit = (tool.update.method == UpdateMethod.GIT_PULL)

            if not prefer_commit:
                rel = self._fetch_latest_github_release(repo, net_cfg)
                if rel.get("found"):
                    tag_name = rel["tag_name"]
                    assets = rel.get("assets", [])
                    tool.update.latest_version = tag_name
                    release_info["latest_version"] = tag_name
                    release_info["release_url"] = rel.get("release_url") or release_info["release_url"]
                    release_info["release_notes"] = rel.get("release_notes", "")
                    for asset in assets:
                        release_info["download_assets"].append({
                            "name": asset.get("name"),
                            "url": asset.get("browser_download_url"),
                            "size_mb": round((asset.get("size") or 0) / (1024 * 1024), 2)
                        })

                    best_asset = self.select_best_windows_asset(assets, tool.name)
                    if best_asset:
                        release_info["recommended_asset"] = {
                            "name": best_asset.get("name"),
                            "url": best_asset.get("browser_download_url"),
                            "size_mb": round((best_asset.get("size") or 0) / (1024 * 1024), 2)
                        }

                    if self._is_newer_version(tool.update.current_version, tag_name):
                        release_info["has_update"] = True
                    else:
                        staleness = self._fetch_release_staleness(
                            repo=repo,
                            tag_name=tag_name,
                            branch=tool.update.branch,
                            published_at=rel.get("published_at", ""),
                            net_cfg=net_cfg,
                        )
                        commits_since = staleness.get("commits_since")
                        age_days = staleness.get("age_days")
                        if (
                            commits_since is not None
                            and commits_since >= STALE_RELEASE_MIN_COMMITS
                            and age_days is not None
                            and age_days >= STALE_RELEASE_MIN_DAYS
                        ):
                            cm = self._fetch_latest_github_commit(repo, net_cfg)
                            if cm.get("found"):
                                sha = cm["sha"]
                                local_sha = self._extract_commit_sha(tool.update.current_version)
                                if not (local_sha and self._is_same_commit(local_sha, sha)):
                                    git_ver = f"git@{sha}"
                                    tool.update.latest_version = git_ver
                                    release_info["latest_version"] = (
                                        f"{git_ver} (Release {tag_name} 已滞后 {commits_since} 提交/{int(age_days)} 天)"
                                    )
                                    release_info["has_update"] = True
                elif rel.get("no_releases"):
                    # 仓库确实没有发布过 Release，回退检测最新 Commit
                    prefer_commit = True
                elif rel.get("error"):
                    release_info["error"] = f"连接 GitHub 检测更新失败: {rel['error']}"

            if prefer_commit and not release_info.get("error"):
                cm = self._fetch_latest_github_commit(repo, net_cfg)
                if cm.get("found"):
                    sha = cm["sha"]
                    msg = cm.get("message", "")
                    git_ver = f"git@{sha}"
                    tool.update.latest_version = git_ver
                    release_info["latest_version"] = f"{git_ver} ({msg[:30]})" if msg else git_ver
                    local_sha = self._extract_commit_sha(tool.update.current_version)
                    if local_sha:
                        release_info["has_update"] = not self._is_same_commit(local_sha, sha)
                    elif tool.update.current_version not in ("未知", "待导入目录检测"):
                        release_info["has_update"] = (tool.update.current_version != git_ver)
                elif cm.get("error"):
                    release_info["error"] = f"连接 GitHub 检测更新失败: {cm['error']}"

        config_manager.patch_tool_fields(tool.id, update=tool.update)
        return {
            "success": True,
            "tool_id": tool.id,
            "tool_name": tool.name,
            **release_info
        }

    # -------------------------------------------------------------------------
    # 实时更新进度查询
    # -------------------------------------------------------------------------
    def get_tool_update_progress(self, tool_id: str) -> Dict[str, Any]:
        """获取指定工具的实时更新进度状态"""
        with self._lock:
            task = self._tasks.get(tool_id)
            if not task:
                return {"status": "idle", "percent": 0, "message": "无更新任务进行中"}
            return dict(task)

    # -------------------------------------------------------------------------
    # 更新执行调度入口
    # -------------------------------------------------------------------------
    def execute_tool_update(self, tool: ToolConfig) -> Dict[str, Any]:
        """
        触发工具的实际更新操作：
        1. 优先调用第三方自带更新器 (builtin_updater_cmd)
        2. 若为 Git 仓库部署，异步执行 git pull
        3. 若为 GitHub Release 发行版，异步下载 Asset 并安全解压覆盖
        """
        if runner_service.is_tool_running(tool.id):
            return {"success": False, "error": f"[{tool.name}] 当前正在运行中，请先停止后再执行更新"}
        conflict = runner_service.find_root_conflict(tool)
        if conflict:
            return {"success": False, "error": f"同工具目录的流程卡 [{conflict['tool_name']}] 正在运行中，禁止并发更新"}

        # 1. 优先检查是否有配置内置更新程序
        if tool.update.builtin_updater_cmd:
            cmd = tool.update.builtin_updater_cmd
            cwd = tool.root_dir if (tool.root_dir and os.path.exists(tool.root_dir)) else None
            try:
                cmd_parts = split_safe_command(cmd)
                if not cmd_parts:
                    return {"success": False, "error": "内置更新命令为空"}
                proc = subprocess.Popen(cmd_parts, cwd=cwd, shell=False)
                runner_service.emit_system_log(f"已启动 [{tool.name}] 内置更新程序 (PID={proc.pid}): {cmd}", tool.id)
                return {"success": True, "message": f"已启动第三方内置更新程序: {cmd}"}
            except Exception as e:
                return {"success": False, "error": f"调用内置更新程序失败: {e}"}

        # 2. 检查是否可以通过 Git Pull 自动更新
        if tool.root_dir and os.path.exists(os.path.join(tool.root_dir, ".git")):
            with self._lock:
                existing = self._tasks.get(tool.id)
                if existing and existing.get("status") in ("downloading", "extracting", "preparing"):
                    return {"success": False, "error": f"当前工具已在更新中 ({existing.get('message', '')})"}
                self._tasks[tool.id] = {
                    "status": "downloading",
                    "percent": 30,
                    "speed_str": "",
                    "message": "正在执行 git pull 拉取最新代码...",
                    "error": None,
                }
            t = threading.Thread(target=self._run_git_pull_update, args=(tool,), daemon=True)
            t.start()
            return {
                "success": True,
                "status": "started",
                "message": f"已在后台启动 [{tool.name}] Git Pull 更新..."
            }

        # 3. GitHub Release 发行版自动下载解压更新
        repo = (tool.update.github_repo or "").strip().strip("/")
        if not repo or not re.match(r"^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$", repo):
            return {
                "success": False,
                "error": "未配置合法的 GitHub 仓库路径 (owner/repo) 或更新方式，无法执行自动更新"
            }

        with self._lock:
            existing = self._tasks.get(tool.id)
            if existing and existing.get("status") in ("downloading", "extracting", "preparing"):
                return {"success": False, "error": f"当前工具已在更新中 ({existing.get('message', '')})"}
            self._tasks[tool.id] = {
                "status": "preparing",
                "percent": 0,
                "speed_str": "",
                "message": "正在获取最新 Release 详情并排查进程占用...",
                "error": None,
            }

        t = threading.Thread(target=self._run_github_release_update, args=(tool,), daemon=True)
        t.start()
        return {
            "success": True,
            "status": "started",
            "message": f"已在后台启动 [{tool.name}] 的 Release 安装包下载与更新..."
        }

    # -------------------------------------------------------------------------
    # 后台线程：Git Pull 更新执行
    # -------------------------------------------------------------------------
    def _run_git_pull_update(self, tool: ToolConfig) -> None:
        tool_id = tool.id
        with self._lock:
            self._tasks[tool_id] = {
                "status": "downloading",
                "percent": 30,
                "speed_str": "",
                "message": "正在执行 git pull 拉取最新代码...",
                "error": None
            }
        runner_service.emit_system_log(f"[{tool.name}] 正在执行 git pull 同步最新代码...", tool_id)
        try:
            out = subprocess.check_output(
                ["git", "pull"],
                cwd=tool.root_dir,
                stderr=subprocess.STDOUT,
                timeout=60,
                creationflags=NO_WINDOW_FLAGS
            )
            output_text = decode_console_bytes(out).strip()
            runner_service.emit_system_log(f"[{tool.name}] Git 更新输出:\n{output_text}", tool_id)
            self.check_tool_update(tool)
            with self._lock:
                self._tasks[tool_id] = {
                    "status": "completed",
                    "percent": 100,
                    "speed_str": "",
                    "message": "Git Pull 更新完成",
                    "error": None
                }
        except Exception as e:
            err_msg = f"Git Pull 执行失败: {e}"
            runner_service.emit_system_log(f"[{tool.name}] {err_msg}", tool_id)
            with self._lock:
                self._tasks[tool_id] = {
                    "status": "failed",
                    "percent": 0,
                    "speed_str": "",
                    "message": err_msg,
                    "error": err_msg
                }

    # -------------------------------------------------------------------------
    # 后台线程：GitHub Release 自动下载并解压覆盖
    # -------------------------------------------------------------------------
    def _run_github_release_update(self, tool: ToolConfig) -> None:
        tool_id = tool.id
        tool_name = tool.name
        temp_zip_path = None
        temp_extract_dir = None

        with self._lock:
            self._tasks[tool_id] = {
                "status": "preparing",
                "percent": 0,
                "speed_str": "",
                "message": "正在获取最新 Release 详情并排查进程占用...",
                "error": None
            }

        runner_service.emit_system_log(f"正在为 [{tool_name}] 准备自动更新...", tool_id)

        try:
            # 步骤 1: 扫描并清理可能占用目录的进程
            self.release_dir_occupations(tool.root_dir, tool_name)

            # 步骤 2: 查询最新 Release 信息并挑选最佳 Windows 压缩包 (API 限流时自动回退网页端)
            repo = tool.update.github_repo.strip().strip("/")
            net_cfg = self.get_network_config()
            rel = self._fetch_latest_github_release(repo, net_cfg)
            if not rel.get("found"):
                err_detail = rel.get("error") or "仓库未发布任何 Release"
                raise RuntimeError(f"获取 GitHub Release 失败: {err_detail}")

            tag_name = rel.get("tag_name") or "latest"
            assets = rel.get("assets", [])

            best_asset = self.select_best_windows_asset(assets, tool_name)
            if not best_asset:
                raise RuntimeError("未在 Release 中找到适用于 Windows 系统的压缩包资产")

            asset_name = best_asset.get("name")
            download_url = best_asset.get("browser_download_url")
            if not download_url:
                raise RuntimeError("Release 资产缺少有效的下载地址 (browser_download_url)")
            asset_size = best_asset.get("size") or 0
            size_mb = round(asset_size / (1024 * 1024), 2)
            size_label = f"{size_mb} MB" if asset_size > 0 else "未知大小"

            runner_service.emit_system_log(
                f"[{tool_name}] 匹配到更新安装包: {asset_name} ({size_label})，版本: {tag_name}", tool_id
            )

            # 步骤 3: 确定下载 URL (优先应用加速镜像)
            download_targets = []
            if net_cfg["mirror_prefix"]:
                download_targets.append(f"{net_cfg['mirror_prefix']}{download_url}")
            download_targets.append(download_url)

            # 准备临时存储文件
            run_nonce = uuid.uuid4().hex[:6]
            temp_zip_path = os.path.join(tempfile.gettempdir(), f"gab_upd_{tool_id}_{run_nonce}.zip")

            with self._lock:
                self._tasks[tool_id] = {
                    "status": "downloading",
                    "percent": 0,
                    "downloaded_bytes": 0,
                    "total_bytes": asset_size,
                    "speed_str": "连接中...",
                    "message": f"正在下载 {asset_name} ({size_mb} MB)...",
                    "asset_name": asset_name,
                    "new_version": tag_name,
                    "error": None
                }

            # 步骤 4: 执行流式下载
            download_success = False
            last_err = None

            for target_url in download_targets:
                runner_service.emit_system_log(f"[{tool_name}] 正在连接下载源: {target_url[:60]}...", tool_id)
                try:
                    with requests.get(target_url, stream=True, timeout=20, proxies=net_cfg["proxies"]) as r:
                        if r.status_code not in (200, 206):
                            raise RuntimeError(f"HTTP 状态码异常: {r.status_code}")

                        total_length = int(r.headers.get("content-length") or asset_size)
                        downloaded = 0
                        start_time = time.time()
                        last_log_time = start_time
                        last_log_bytes = 0

                        with open(temp_zip_path, "wb") as f:
                            for chunk in r.iter_content(chunk_size=128 * 1024):
                                if chunk:
                                    f.write(chunk)
                                    downloaded += len(chunk)
                                    now = time.time()
                                    duration = now - last_log_time
                                    
                                    # 每 0.8 秒更新一次速度与前端进度
                                    if duration >= 0.8:
                                        speed_mb = (downloaded - last_log_bytes) / (1024 * 1024) / duration
                                        pct = int((downloaded / total_length) * 100) if total_length > 0 else 0
                                        pct = min(99, max(0, pct))
                                        speed_str = f"{speed_mb:.1f} MB/s"
                                        
                                        with self._lock:
                                            self._tasks[tool_id]["percent"] = pct
                                            self._tasks[tool_id]["downloaded_bytes"] = downloaded
                                            self._tasks[tool_id]["total_bytes"] = total_length
                                            self._tasks[tool_id]["speed_str"] = speed_str
                                            self._tasks[tool_id]["message"] = f"下载中 {pct}% ({speed_str})"

                                        # 每 20% 在控制台输出一次阶段日志
                                        if pct % 20 == 0:
                                            runner_service.emit_system_log(
                                                f"[{tool_name}] 下载进度: {pct}% ({round(downloaded/(1024*1024), 1)}/{round(total_length/(1024*1024), 1)} MB, {speed_str})",
                                                tool_id
                                            )

                                        last_log_time = now
                                        last_log_bytes = downloaded

                        download_success = True
                        break
                except Exception as e:
                    last_err = e
                    runner_service.emit_system_log(f"[{tool_name}] 下载源连接失败，尝试备用线路: {e}", tool_id)
                    if os.path.exists(temp_zip_path):
                        try:
                            os.remove(temp_zip_path)
                        except Exception:
                            pass

            if not download_success:
                raise RuntimeError(f"下载失败: {last_err}")

            # 步骤 5: 解压缩到临时解压目录
            with self._lock:
                self._tasks[tool_id]["status"] = "extracting"
                self._tasks[tool_id]["percent"] = 99
                self._tasks[tool_id]["message"] = "正在安全解压并覆盖安装..."

            runner_service.emit_system_log(f"[{tool_name}] 下载完成，正在解压更新包并保留用户配置...", tool_id)

            temp_extract_dir = os.path.join(tempfile.gettempdir(), f"gab_ext_{tool_id}_{uuid.uuid4().hex[:6]}")
            os.makedirs(temp_extract_dir, exist_ok=True)

            extract_root_real = os.path.realpath(temp_extract_dir)
            with zipfile.ZipFile(temp_zip_path, 'r') as zip_ref:
                for member in zip_ref.infolist():
                    dest_real = os.path.realpath(os.path.join(extract_root_real, member.filename))
                    if os.path.commonpath([extract_root_real, dest_real]) != extract_root_real:
                        raise RuntimeError(f"压缩包包含非法越界路径: {member.filename}")
                zip_ref.extractall(temp_extract_dir)

            # 检查解压根层级：若解压目录只包含一个单文件夹且无平级文件，自动下沉一级
            extracted_items = os.listdir(temp_extract_dir)
            actual_src_dir = temp_extract_dir
            if len(extracted_items) == 1:
                single_sub = os.path.join(temp_extract_dir, extracted_items[0])
                if os.path.isdir(single_sub):
                    actual_src_dir = single_sub

            # 步骤 6: 保护用户配置，安全合并覆盖到 tool.root_dir
            self.safe_extract_and_merge(actual_src_dir, tool.root_dir, tool_name)

            # 步骤 7: 刷新探测本地版本并落盘配置
            tool.update.current_version = tag_name
            tool.update.latest_version = tag_name
            tool.update.last_check_time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

            try:
                from gab.adapters.registry import adapter_registry
                ad = adapter_registry.get_adapter(tool.adapter_id)
                detected = ad.probe_version(
                    root_dir=tool.root_dir,
                    exec_path=tool.cli_exec_path or tool.gui_exec_path,
                )
                if detected:
                    tool.update.current_version = detected
            except Exception:
                pass

            config_manager.patch_tool_fields(tool.id, update=tool.update)

            success_msg = f"[{tool_name}] 自动更新安装完成！当前版本已成功升级至: {tool.update.current_version}"
            runner_service.emit_system_log(success_msg, tool_id)

            with self._lock:
                self._tasks[tool_id] = {
                    "status": "completed",
                    "percent": 100,
                    "speed_str": "",
                    "message": success_msg,
                    "new_version": tool.update.current_version,
                    "error": None
                }

        except Exception as e:
            err_msg = f"更新失败: {e}"
            runner_service.emit_system_log(f"[{tool_name}] {err_msg}", tool_id)
            with self._lock:
                self._tasks[tool_id] = {
                    "status": "failed",
                    "percent": 0,
                    "speed_str": "",
                    "message": err_msg,
                    "error": err_msg
                }
        finally:
            # 清理临时文件
            if temp_zip_path and os.path.exists(temp_zip_path):
                try:
                    os.remove(temp_zip_path)
                except Exception:
                    pass
            if temp_extract_dir and os.path.exists(temp_extract_dir):
                try:
                    shutil.rmtree(temp_extract_dir, ignore_errors=True)
                except Exception:
                    pass

    def check_all_tools_updates_silent(self, source_label: str = "后台静默") -> Dict[str, Any]:
        """后台静默批量巡检已纳管脚本的远端版本（不依赖前端窗口开启）"""
        tools = [t for t in config_manager.config.tools if t.enabled]
        checked = 0
        updated_tools: List[Dict[str, Any]] = []
        errors: List[Dict[str, str]] = []

        for tool in tools:
            repo = (tool.update.github_repo or "").strip()
            has_git = bool(tool.root_dir and os.path.exists(os.path.join(tool.root_dir, ".git")))
            if not repo and not has_git:
                continue
            checked += 1
            try:
                res = self.check_tool_update(tool)
                if res.get("has_update"):
                    updated_tools.append({
                        "tool_id": tool.id,
                        "tool_name": tool.name,
                        "current_version": res.get("current_version", ""),
                        "latest_version": res.get("latest_version", ""),
                    })
                elif res.get("error"):
                    errors.append({"tool_id": tool.id, "tool_name": tool.name, "error": str(res["error"])})
            except Exception as e:
                errors.append({"tool_id": tool.id, "tool_name": tool.name, "error": str(e)})

        if checked > 0:
            if updated_tools:
                names = "、".join(f"{u['tool_name']}({u['latest_version']})" for u in updated_tools[:5])
                runner_service.emit_system_log(
                    f"[{source_label}版本巡检] 已检查 {checked} 项脚本，发现 {len(updated_tools)} 项可更新: {names}"
                )
            else:
                runner_service.emit_system_log(
                    f"[{source_label}版本巡检] 已检查 {checked} 项脚本，全部为最新版本。"
                )

        return {
            "success": True,
            "checked_count": checked,
            "updated_tools": updated_tools,
            "errors": errors,
        }


updater_service = UpdaterService()
