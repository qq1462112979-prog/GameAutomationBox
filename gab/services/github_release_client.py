# -*- coding: utf-8 -*-
"""
GitHub Releases / Commits 抓取、资产匹配与语义化版本比对客户端
为 UpdaterService 提供无状态的网络请求（API 优先 + 网页端/Atom 回退）与版本号判定逻辑。
"""

import os
import re
import threading
import urllib.parse
from typing import Any, Callable, Dict, List, Optional, Tuple

import requests

from gab.core.config import config_manager


class DownloadCancelledError(RuntimeError):
    """当用户主动中止下载任务时抛出，禁止触发备用线路重试"""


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


def _request_with_proxy_fallback(
    url: str,
    headers: Dict[str, str],
    proxies: Dict[str, str],
    timeout: int = 10,
    stream: bool = False,
    allow_redirects: bool = True,
) -> requests.Response:
    """执行 GET 请求；若代理连接失败则自动尝试直连一次"""
    try:
        return requests.get(
            url,
            headers=headers,
            timeout=timeout,
            proxies=proxies,
            stream=stream,
            allow_redirects=allow_redirects,
        )
    except requests.exceptions.ProxyError:
        if proxies:
            return requests.get(
                url,
                headers=headers,
                timeout=timeout,
                stream=stream,
                allow_redirects=allow_redirects,
            )
        raise


def github_get(
    url: str,
    headers: Dict[str, str],
    proxies: Dict[str, str],
    timeout: int = 10,
    allow_redirects: bool = True,
) -> requests.Response:
    """执行 GitHub GET 请求；若代理连接失败则自动尝试直连一次"""
    return _request_with_proxy_fallback(
        url=url,
        headers=headers,
        proxies=proxies,
        timeout=timeout,
        stream=False,
        allow_redirects=allow_redirects,
    )


def resolve_github_auth_token() -> str:
    """读取环境变量中的可选 GitHub 访问令牌"""
    for env_key in ("GAB_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"):
        val = os.environ.get(env_key, "").strip()
        if val:
            return val
    return ""


def _build_github_api_headers() -> Dict[str, str]:
    headers = {"Accept": "application/vnd.github.v3+json", "User-Agent": "GameAutomationBox/1.0"}
    token = resolve_github_auth_token()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def fetch_latest_github_release(repo: str, net_cfg: Dict[str, Any]) -> Dict[str, Any]:
    """获取 GitHub 仓库最新 Release 信息与资产列表（API 优先，受限自动回退网页）"""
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
            if api_status_code in (401, 403):
                return {
                    "found": False,
                    "no_releases": False,
                    "error": f"{api_error}，且网页端不可访问 (HTTP 404；若仓库为私有，请设为公开或配置 GITHUB_TOKEN)",
                }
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
        err_detail = f"{api_error}; 网页回退失败: {e}" if api_error else str(e)
        return {"found": False, "no_releases": False, "error": err_detail}


def fetch_latest_github_commit(
    repo: str,
    net_cfg: Dict[str, Any],
    branch: str = "",
) -> Dict[str, Any]:
    """获取无 Release 仓库的最新 Commit（API 优先并携带可选 Token，受限时自动回退 commits.atom）"""
    proxies = net_cfg.get("proxies") or {}
    api_headers = _build_github_api_headers()
    clean_branch = (branch or "").strip()
    qs = f"sha={urllib.parse.quote(clean_branch, safe='')}&per_page=1" if clean_branch else "per_page=1"
    commits_url = f"https://api.github.com/repos/{repo}/commits?{qs}"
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

    atom_url = (
        f"https://github.com/{repo}/commits/{urllib.parse.quote(clean_branch, safe='')}.atom"
        if clean_branch
        else f"https://github.com/{repo}/commits.atom"
    )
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


def _build_asset_download_attempts(
    browser_download_url: str,
    api_asset_url: str,
    mirror_prefix: str,
) -> List[Tuple[str, str]]:
    """构建 Release 资产下载候选线路（公开源优先加速镜像，失败回退直连与 API 鉴权通道）"""
    browser_url = (browser_download_url or "").strip()
    api_url = (api_asset_url or "").strip()
    mirror_url = f"{mirror_prefix}{browser_url}" if (mirror_prefix and browser_url) else ""

    raw_attempts = [("mirror", mirror_url), ("direct", browser_url), ("api", api_url)]
    return [(mode, url) for mode, url in raw_attempts if url]


def _open_asset_download_stream(
    mode: str,
    target_url: str,
    proxies: Dict[str, str],
    timeout: int,
) -> requests.Response:
    """打开资产下载流；API 模式自动附带 Bearer 令牌并两段式跟随预签名重定向"""
    if mode != "api":
        return _request_with_proxy_fallback(
            url=target_url,
            headers={"User-Agent": "GameAutomationBox/1.0"},
            proxies=proxies,
            timeout=timeout,
            stream=True,
            allow_redirects=True,
        )

    token = resolve_github_auth_token()
    if not token:
        raise RuntimeError("未配置 GITHUB_TOKEN")

    api_headers = {
        "Accept": "application/octet-stream",
        "Authorization": f"Bearer {token}",
        "User-Agent": "GameAutomationBox/1.0",
    }
    resp = _request_with_proxy_fallback(
        url=target_url,
        headers=api_headers,
        proxies=proxies,
        timeout=timeout,
        stream=True,
        allow_redirects=False,
    )
    if resp.status_code in (301, 302, 303, 307, 308):
        redirect_url = (resp.headers.get("location") or "").strip()
        resp.close()
        if not redirect_url:
            raise RuntimeError("GitHub API 资产重定向缺少 Location")
        # 预签名对象存储链接自带鉴权签名，不再透传 GitHub Bearer 头与第三方加速镜像
        return _request_with_proxy_fallback(
            url=redirect_url,
            headers={"User-Agent": "GameAutomationBox/1.0"},
            proxies=proxies,
            timeout=timeout,
            stream=True,
            allow_redirects=True,
        )
    return resp


def download_github_release_asset(
    browser_download_url: str,
    dest_path: str,
    net_cfg: Dict[str, Any],
    api_asset_url: str = "",
    release_source: str = "",
    expected_size: int = 0,
    timeout: int = 20,
    on_progress: Optional[Callable[[int, int], None]] = None,
    on_attempt: Optional[Callable[[str, str], None]] = None,
    on_attempt_error: Optional[Callable[[str, Exception], None]] = None,
    cancel_event: Optional[threading.Event] = None,
) -> Dict[str, Any]:
    """流式下载 GitHub Release 资产（兼容公开镜像加速、私有仓库 API 鉴权与实时取消中断）"""
    proxies: Dict[str, str] = dict(net_cfg.get("proxies") or {})
    mirror_prefix = str(net_cfg.get("mirror_prefix") or "").strip()
    attempts = _build_asset_download_attempts(
        browser_download_url=browser_download_url,
        api_asset_url=api_asset_url,
        mirror_prefix=mirror_prefix,
    )
    if not attempts:
        raise RuntimeError("缺少可用的 Release 资产下载地址")

    last_err: Optional[Exception] = None
    for mode, target_url in attempts:
        if cancel_event is not None and cancel_event.is_set():
            raise DownloadCancelledError("更新已取消")
        if on_attempt is not None:
            on_attempt(mode, target_url)
        resp: Optional[requests.Response] = None
        try:
            resp = _open_asset_download_stream(mode, target_url, proxies, timeout)
            if cancel_event is not None and cancel_event.is_set():
                raise DownloadCancelledError("更新已取消")
            if resp.status_code not in (200, 206):
                raise RuntimeError(f"HTTP 状态码异常: {resp.status_code}")

            content_length = 0
            raw_content_length = resp.headers.get("content-length")
            if raw_content_length:
                try:
                    content_length = int(raw_content_length)
                except (TypeError, ValueError):
                    content_length = 0
            total_length = content_length or expected_size or 0
            downloaded = 0
            with open(dest_path, "wb") as f:
                for chunk in resp.iter_content(chunk_size=128 * 1024):
                    if cancel_event is not None and cancel_event.is_set():
                        raise DownloadCancelledError("更新已取消")
                    if not chunk:
                        continue
                    f.write(chunk)
                    downloaded += len(chunk)
                    if on_progress is not None:
                        on_progress(downloaded, total_length)

            if cancel_event is not None and cancel_event.is_set():
                raise DownloadCancelledError("更新已取消")

            expected_known = expected_size if expected_size > 0 else content_length
            if (content_length > 0 and downloaded != content_length) or (
                expected_size > 0 and downloaded != expected_size
            ):
                raise RuntimeError(
                    f"下载内容不完整或被截断: 期望 {expected_known} 字节，实际 {downloaded} 字节"
                )
            return {
                "downloaded_bytes": downloaded,
                "total_bytes": total_length,
                "source_mode": mode,
            }
        except DownloadCancelledError:
            if os.path.exists(dest_path):
                try:
                    os.remove(dest_path)
                except OSError:
                    pass
            raise
        except Exception as exc:
            # 仅当无更具体的 HTTP/网络错误时记录缺少令牌提示，避免覆盖公网 404 等真实原因
            if mode == "api" and last_err is not None and "未配置 GITHUB_TOKEN" in str(exc):
                if "404" in str(last_err) or "403" in str(last_err) or "401" in str(last_err):
                    last_err = RuntimeError(f"{last_err}（若仓库为私有，请配置 GITHUB_TOKEN）")
            else:
                last_err = exc
            if os.path.exists(dest_path):
                try:
                    os.remove(dest_path)
                except OSError:
                    pass
            if on_attempt_error is not None:
                on_attempt_error(mode, exc)
        finally:
            if resp is not None:
                try:
                    resp.close()
                except Exception:
                    pass

    raise RuntimeError(str(last_err or "未知下载错误"))


