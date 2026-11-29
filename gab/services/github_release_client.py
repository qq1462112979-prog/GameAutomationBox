# -*- coding: utf-8 -*-
"""
GitHub Releases / Commits 抓取、资产匹配与语义化版本比对客户端
为 UpdaterService 提供无状态的网络请求（API 优先 + 网页端/Atom 回退）与版本号判定逻辑。
"""

import json
import os
import re
import shutil
import subprocess
import urllib.parse
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import requests

from gab.core.config import config_manager
from gab.core.win_utils import NO_WINDOW_FLAGS, decode_console_bytes

# 当最新 Release 相对主分支滞后过多 Commit 且距发布已过较长时间时，补充提示 Commit 更新
STALE_RELEASE_MIN_COMMITS = 20
STALE_RELEASE_MIN_DAYS = 14


def get_network_config() -> Dict[str, Any]:
    """获取当前配置的网络代理与 GitHub 加速镜像前缀"""
    settings = config_manager.config.settings
    http_proxy = getattr(settings, "http_proxy", "").strip()
    if http_proxy and "://" not in http_proxy:
        http_proxy = f"http://{http_proxy}"
    mirror_prefix = getattr(settings, "github_proxy_prefix", "https://ghfast.top/").strip()
    if mirror_prefix and not mirror_prefix.endswith("/"):
        mirror_prefix += "/"
    proxies = {"http": http_proxy, "https": http_proxy} if http_proxy else {}
    return {
        "proxies": proxies,
        "mirror_prefix": mirror_prefix,
    }


def select_best_windows_asset(assets: List[Dict[str, Any]], tool_name: str = "") -> Optional[Dict[str, Any]]:
    """从 Release 资源列表中智能匹配最适合 Windows 系统的压缩包资产"""
    if not assets:
        return None

    exclude_kw = [
        ".apk", "android", "arm64", "armv7", "aarch64",
        "linux", "macos", "darwin", ".deb", ".rpm", ".dmg", ".pkg", ".appimage",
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

    clean_tool = re.sub(r"[^a-zA-Z0-9]", "", tool_name.lower())

    def score_asset(asset: Dict[str, Any]) -> int:
        score = 0
        name = (asset.get("name") or "").lower()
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
        if "debug" in name or "symbols" in name:
            score -= 100
        return score

    candidates.sort(key=score_asset, reverse=True)
    return candidates[0]


def split_git_describe_version(ver: str) -> Tuple[str, int, str]:
    """解析 git describe 格式 (如 v2.6.1-9-gc2e3865b) -> (基础Tag, 领先提交数, Commit SHA)"""
    cleaned = (ver or "").strip()
    m = re.match(r"^(.+?)-(\d+)-g([0-9a-fA-F]{4,40})(?:-dirty)?$", cleaned)
    if m:
        return m.group(1).strip(), int(m.group(2)), m.group(3).lower()
    return cleaned, 0, ""


def extract_commit_sha(ver: str) -> str:
    """从 git@<sha> 或 git describe 字符串中提取 Commit SHA"""
    cleaned = (ver or "").strip()
    m = re.match(r"^git@([0-9a-fA-F]{4,40})\b", cleaned)
    if m:
        return m.group(1).lower()
    _, _, sha = split_git_describe_version(cleaned)
    return sha


def is_same_commit(local_sha: str, remote_sha: str) -> bool:
    """基于前缀比对两个短/长 Commit SHA 是否指向同一提交（兼容 7/8 位短哈希差异）"""
    a = (local_sha or "").strip().lower()
    b = (remote_sha or "").strip().lower()
    if not a or not b:
        return False
    if min(len(a), len(b)) >= 7:
        return a.startswith(b) or b.startswith(a)
    return a == b


def is_newer_version(current_ver: str, latest_ver: str) -> bool:
    """比较本地版本与远端版本，判断远端是否为更新版本"""
    cur = (current_ver or "").strip()
    lat = (latest_ver or "").strip()
    if not cur or cur in ("未知", "待导入目录检测") or not lat or lat == "未知":
        return False

    if cur.startswith("git@"):
        if lat.startswith("git@"):
            return not is_same_commit(extract_commit_sha(cur), extract_commit_sha(lat))
        return True

    cur_base, _, _ = split_git_describe_version(cur)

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
        if c_suf and not l_suf:
            return True
        if not c_suf and l_suf:
            return False
        return l_suf != c_suf

    return lat.lstrip("vV") != cur_base.lstrip("vV")


def github_get(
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


def _get_github_auth_token() -> str:
    """读取可选 GitHub 访问令牌（提升 API 限额并支持私有仓库 Release 检测）"""
    for env_key in ("GAB_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"):
        val = os.environ.get(env_key, "").strip()
        if val:
            return val
    return ""


def _build_github_api_headers() -> Dict[str, str]:
    headers = {"Accept": "application/vnd.github.v3+json", "User-Agent": "GameAutomationBox/1.0"}
    token = _get_github_auth_token()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _fetch_release_via_gh_cli(repo: str, net_cfg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """当 API/网页匿名通道受限或仓库为私有时，尝试通过本机已登录 gh CLI 静默读取最新 Release"""
    gh_exe = shutil.which("gh")
    if not gh_exe:
        return None

    env = os.environ.copy()
    proxies = net_cfg.get("proxies") or {}
    http_proxy = str(proxies.get("http") or proxies.get("https") or "").strip()
    if http_proxy:
        env.setdefault("HTTP_PROXY", http_proxy)
        env.setdefault("HTTPS_PROXY", http_proxy)

    try:
        res = subprocess.run(
            [gh_exe, "api", f"repos/{repo}/releases/latest"],
            capture_output=True,
            timeout=6,
            env=env,
            creationflags=NO_WINDOW_FLAGS,
        )
        if res.returncode != 0:
            return None
        raw = decode_console_bytes(res.stdout or b"").strip()
        if not raw.startswith("{"):
            return None
        data = json.loads(raw)
        tag_name = str(data.get("tag_name") or data.get("name") or "").strip()
        if not tag_name:
            return None
        return {
            "found": True,
            "no_releases": False,
            "source": "gh",
            "tag_name": tag_name,
            "release_url": data.get("html_url", f"https://github.com/{repo}/releases/tag/{tag_name}"),
            "release_notes": (data.get("body") or "")[:600],
            "published_at": data.get("published_at") or "",
            "assets": data.get("assets", []),
            "error": "",
        }
    except Exception:
        return None


def fetch_latest_github_release(repo: str, net_cfg: Dict[str, Any]) -> Dict[str, Any]:
    """获取 GitHub 仓库最新 Release 信息与资产列表（API 优先，受限自动回退网页/gh CLI）"""
    proxies = net_cfg.get("proxies") or {}
    api_headers = _build_github_api_headers()
    web_headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) GameAutomationBox/1.0"}

    api_url = f"https://api.github.com/repos/{repo}/releases/latest"
    api_error = ""
    api_status_code = 0
    try:
        resp = github_get(api_url, api_headers, proxies, timeout=8)
        api_status_code = resp.status_code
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

    web_latest_url = f"https://github.com/{repo}/releases/latest"
    try:
        w_resp = github_get(web_latest_url, web_headers, proxies, timeout=10, allow_redirects=False)
        tag_name = ""
        if w_resp.status_code in (301, 302, 303, 307, 308):
            loc = w_resp.headers.get("location", "")
            if "/releases/tag/" in loc:
                raw_tag = loc.split("/releases/tag/")[-1].split("?")[0].split("#")[0].strip("/")
                tag_name = urllib.parse.unquote(raw_tag)
            elif loc.rstrip("/").endswith("/releases"):
                return {"found": False, "no_releases": True, "error": ""}
        elif w_resp.status_code == 404:
            gh_res = _fetch_release_via_gh_cli(repo, net_cfg)
            if gh_res is not None:
                return gh_res
            if api_status_code in (401, 403):
                return {
                    "found": False,
                    "no_releases": False,
                    "error": f"{api_error}，且网页端不可访问 (HTTP 404；若仓库为私有，请设为公开、配置 GITHUB_TOKEN 或登录 gh CLI)",
                }
            return {"found": False, "no_releases": True, "error": ""}
        elif w_resp.status_code == 200:
            m = re.search(rf"/{re.escape(repo)}/releases/tag/([^\x22\s<>?#]+)", w_resp.text)
            if m:
                tag_name = urllib.parse.unquote(m.group(1).strip("/"))
            else:
                return {"found": False, "no_releases": True, "error": ""}

        if not tag_name:
            gh_res = _fetch_release_via_gh_cli(repo, net_cfg)
            if gh_res is not None:
                return gh_res
            return {
                "found": False,
                "no_releases": False,
                "error": api_error or f"网页端检测返回 HTTP {w_resp.status_code}",
            }

        assets: List[Dict[str, Any]] = []
        encoded_tag = urllib.parse.quote(tag_name, safe="")
        assets_url = f"https://github.com/{repo}/releases/expanded_assets/{encoded_tag}"
        try:
            a_resp = github_get(assets_url, web_headers, proxies, timeout=10)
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
        gh_res = _fetch_release_via_gh_cli(repo, net_cfg)
        if gh_res is not None:
            return gh_res
        err_detail = f"{api_error}; 网页回退失败: {e}" if api_error else str(e)
        return {"found": False, "no_releases": False, "error": err_detail}


def fetch_latest_github_commit(repo: str, net_cfg: Dict[str, Any]) -> Dict[str, Any]:
    """获取无 Release 仓库的最新 Commit（API 限流时自动回退 commits.atom）"""
    proxies = net_cfg.get("proxies") or {}
    api_headers = {"Accept": "application/vnd.github.v3+json", "User-Agent": "GameAutomationBox/1.0"}
    commits_url = f"https://api.github.com/repos/{repo}/commits?per_page=1"
    try:
        c_resp = github_get(commits_url, api_headers, proxies, timeout=8)
        if c_resp.status_code == 200 and isinstance(c_resp.json(), list) and c_resp.json():
            latest_c = c_resp.json()[0]
            sha = (latest_c.get("sha") or "")[:7]
            msg = latest_c.get("commit", {}).get("message", "").splitlines()[0]
            if sha:
                return {"found": True, "sha": sha, "message": msg, "error": ""}
    except Exception:
        pass

    atom_url = f"https://github.com/{repo}/commits.atom"
    try:
        a_resp = github_get(atom_url, {"User-Agent": "GameAutomationBox/1.0"}, proxies, timeout=10)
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


def calc_age_days(iso_str: str) -> Optional[float]:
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


def fetch_release_staleness(
    repo: str,
    tag_name: str,
    branch: str,
    published_at: str,
    net_cfg: Dict[str, Any],
) -> Dict[str, Any]:
    """探测最新 Release 相对主分支滞后的 Commit 数与发布距今天数"""
    age_days = calc_age_days(published_at)
    if age_days is not None and age_days < STALE_RELEASE_MIN_DAYS:
        return {"commits_since": None, "age_days": age_days}

    proxies = net_cfg.get("proxies") or {}
    web_headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) GameAutomationBox/1.0"}
    encoded_tag = urllib.parse.quote(tag_name, safe="")
    tag_page_url = f"https://github.com/{repo}/releases/tag/{encoded_tag}"
    commits_since: Optional[int] = None

    try:
        resp = github_get(tag_page_url, web_headers, proxies, timeout=8)
        if resp.status_code == 200:
            if age_days is None:
                m_time = re.search(r'<relative-time[^>]+datetime="([^"]+)"', resp.text)
                if not m_time:
                    m_time = re.search(r'datetime="(\d{4}-\d{2}-\d{2}T[^"]+)"', resp.text)
                if m_time:
                    age_days = calc_age_days(m_time.group(1))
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
            c_resp = github_get(compare_url, api_headers, proxies, timeout=8)
            if c_resp.status_code == 200:
                commits_since = c_resp.json().get("ahead_by")
        except Exception:
            pass

    return {"commits_since": commits_since, "age_days": age_days}

