# GAB HTTP / 实时接口契约 (API_SPEC)

> 源码事实源：应用装配与中间件见 [`gab/api/server.py`](../gab/api/server.py)，业务路由位于 [`gab/api/routers/`](../gab/api/routers/)（`system.py`、`system_diagnostics.py`、`games.py`、`tools.py`、`queues_schedules.py`、`adapters.py`、`remote.py`）。接口变更须以路由实现与测试为准并反向同步本文档。

## 1. 传输与服务约定

* 默认监听本地持久化配置的 `port`（默认 `8765`，支持在 1024–65535 范围内修改持久化；端口占用时智能自愈切换可用端口而不覆盖配置；启用远程访问时默认绑定 `0.0.0.0` 或指定局域网/VPN 网卡 IP，否则仅 `127.0.0.1`）。
* 请求/响应主体为 JSON（UTF-8）；图标接口返回 `image/png`，配对二维码返回带标准 `xmlns` 的独立 SVG 字符串，静态页面与 PWA 清单返回对应文件。
* 页面入口：`GET /`（PC 控制台）、`GET /m` / `/m/` / `/mobile`（移动端 PWA）、`GET /manifest.webmanifest`、`GET /sw.js`、`/static/*`。上述入口响应统一带 `Cache-Control: no-store` 系列防缓存头。

## 2. 鉴权与请求安全模型

* **公共路径**：`/api/remote/handshake`、`/api/remote/auth-status`、`/api/remote/auth`、`/api/remote/pair`、`/api/remote/logout` 免令牌；其余 `/api/*` 请求由 `remote_auth_and_cache_middleware` 校验。
* **回环判定**：仅真实来源 IP 为 `127.0.0.1` / `::1` / `localhost`、`Host` 为回环且不存在外部 `X-Forwarded-For` / `X-Real-IP` / `Forwarded` / `X-Forwarded-Proto` 等代理头时视为本机请求；本机请求免远程口令。
* **受控 CORS（面向独立 Android 客户端壳）**：当 `remote.allow_mobile_app_cors` 开启时，放行标准本地移动壳 Origin（`http://tauri.localhost`、`https://tauri.localhost`、`tauri://localhost`、`capacitor://localhost`、`ionic://localhost`）及用户配置的 `cors_allowed_origins` 白名单（禁止通配符 `*`）；公开只读端点 `GET /api/remote/handshake` 额外允许跨源探活以支持改端口平滑重启后的自动跳转。
* **远程鉴权与设备会话**：仅当非本机且 `remote.require_pin` 为真时须携带有效签名令牌（PIN 未配置时严格 fail-closed 403）；令牌可通过 `Authorization: Bearer <token>`、`X-GAB-Token`、`gab_remote_token` Cookie 或 `Sec-WebSocket-Protocol: gab-auth.<token>` 提交。新签发的 `v2` 令牌绑定持久化设备会话表（`data/remote_devices.json`），支持查看活跃设备与单设备立即踢下线（向下兼容历史 `v1` 令牌）。
* **登录与防爆破**：`POST /api/remote/auth` 与 `POST /api/remote/pair` 均按真实来源 IP 限流（连续失败 8 次锁定 300 秒返回 `429`），支持上报 `device_name`/`client_type`/`app_version`；登出 `POST /api/remote/logout` 同步吊销对应设备会话。
* **本机独占写操作**：通过 `Depends(require_local_request)` 限制为回环桌面客户端（非本机返回 `403`），包括但不限于：`POST /api/settings`、`POST /api/system/open-url`、`POST /api/system/exit`、`POST /api/system/tray-notify`、`POST /api/system/self-update/apply`、`POST /api/dialog/pick`、`POST /api/tools/local-discovery/open-dir`、适配器 YAML 新增/保存/删除/草稿/测试、远程配置/设备吊销/重启/防火墙接口、历史日志打开文件等。远程端只读查询与队列/脚本运行控制走常规鉴权。
* **WebSocket 防跨站劫持与首帧鉴权**：`GET /ws` 握手校验 `Origin` 同源或属于受控白名单 Origin，非法 Origin 以 `4403` 关闭；鉴权支持 Header (`Authorization: Bearer` / `X-GAB-Token`)、`Sec-WebSocket-Protocol: gab-auth.<token>`、Cookie、`?token=`，以及**首帧认证模式 `/ws?auth=frame`**（连接后 5 秒内发送 `{"type": "auth", "token": "..."}`，通过后回复 `{"type": "auth_ok", "device_id": "..."}` 再下发 `init_logs`，杜绝令牌出现在 URL 中）；未鉴权或失败以 `4401` 关闭。

## 3. 错误响应格式

* 业务路由通过 `HTTPException` 返回 FastAPI 标准错误体：`{"detail": "<中文错误说明或结构化详情>"}`，常见状态码 `400`（参数/校验失败）、`401`（令牌或口令无效）、`403`（非本机访问或跨域拒绝）、`404`（资源不存在）、`429`（口令尝试过多）、`500`（服务端执行失败）。
* 远程鉴权中间件拦截时返回 `401`：`{"detail": "需要访问口令认证", "auth_required": true}`。
* 请求体模型校验失败由 FastAPI 返回 `422` 及字段级错误列表。
* 多数业务接口采用 `{"success": true|false, ...}` 包装；失败时可能附带 `error` 或 `message` 字段，调用方需同时兼容 `HTTPException.detail` 与业务错误字段。

## 4. 路由分组总览

### 系统与诊断（`system.py`、`system_diagnostics.py`）

* `GET /api/state` 全局配置、适配器、运行态、队列、定时状态、历史与异常聚合。
* `GET /api/system/instance-info`、`GET /api/system/tray-status`、`POST /api/system/tray-notify`、`POST /api/system/cancel-shutdown`、`POST /api/system/exit`、`POST /api/system/open-url`。
* `GET /api/system/self-update/check`、`GET /api/system/self-update/status`、`POST /api/system/self-update/apply`。
* `POST /api/settings`（支持 `adapter_catalog_url` 与可选只读 `github_token` / `clear_github_token`；返回体与 `/api/state` 恒定脱敏输出 `github_token: ""` 与 `has_github_token`）、`GET /api/window/monitors`。
* `GET /api/system/game-processes`、`POST /api/system/kill-process`、`POST /api/system/kill-all-games`。
* `POST /api/logs/clear`、`POST /api/anomalies/clear`、`GET /api/history/calendar`（按月日历聚合统计，支持 `month`/`game_id`/`tool_id`/`status=abnormal`）、`GET /api/history/calendar/year`（按年日历聚合统计，支持 `year`/`game_id`/`tool_id`/`status=abnormal`）、`GET /api/history`（按单日/月份筛选历史明细）、`GET /api/history/sync-manifest`（按月历史同步清单与确定性 `sha256` ETag，含记录数/异常数/最新时间）、`GET /api/history/{run_id}/log`（跨热缓存与按月归档分片检索）、`POST /api/history/{run_id}/open-file`、`POST /api/dialog/pick`。

### 游戏与模拟器（`games.py`）

* `POST /api/games`、`DELETE /api/games/{game_id}`、`POST /api/games/{game_id}/launch`、`GET /api/games/icon`。
* `GET /api/games/probe-processes`、`GET /api/games/probe-pc-launch`、`POST /api/games/test-pc-window`。
* `GET /api/games/probe-emulator-window`、`POST /api/games/test-emulator-window`、`GET /api/emulators/packages`。

### 脚本卡片与工具库（`tools.py`）

* 本地 `tools/` 发现：`GET /api/tools/local-discovery/summary`、`GET /api/tools/local-discovery/scan`、`POST /api/tools/local-discovery/inspect-candidate`、`POST /api/tools/local-discovery/import`、`POST /api/tools/local-discovery/open-dir`。
* 工具 CRUD 与探测：`POST /api/tools`、`DELETE /api/tools/{tool_id}`、`POST /api/tools/inspect`、`POST /api/tools/inspect-cli`、`GET /api/tools/{tool_id}/icon`。
* 配置沙盒与预设：`GET /api/tools/{tool_id}/config-schema`、`POST /api/tools/{tool_id}/preset-sequence`、`POST/DELETE /api/tools/{tool_id}/blackbox-profile`、`GET /api/tools/{tool_id}/config-file`、`GET /api/tools/{tool_id}/config-snapshots`、`POST /api/tools/{tool_id}/config-snapshots/{snapshot_id}/restore`。
* 运行与接管：`POST /api/tools/{tool_id}/run`、`POST /api/tools/{tool_id}/launch-gui`、`POST /api/tools/{tool_id}/stop`、`POST /api/tools/{tool_id}/stdin`、`POST /api/tools/{tool_id}/web-takeover`、`POST /api/tools/{tool_id}/stop-web-service`、`POST /api/tools/{tool_id}/window-takeover`。
* 更新检测与取消：`POST /api/tools/check-updates`、`GET /api/tools/update-tasks`、`POST /api/tools/{tool_id}/check-update`、`POST /api/tools/{tool_id}/update`（兼容 `/execute-update`）、`POST /api/tools/{tool_id}/update/cancel`、`GET /api/tools/{tool_id}/update-status`（兼容 `/update-progress`）。
* 上游 Release `.zip` 安装与自动纳管：`GET /api/tools/install/preview?adapter_id=...`、`GET /api/tools/install-tasks`、`POST /api/tools/install`（本机独占）、`GET /api/tools/install/{install_id}`、`POST /api/tools/install/{install_id}/cancel`（本机独占）。

### 队列与定时计划（`queues_schedules.py`）

* `POST /api/queues`、`POST /api/queues/{queue_id}/start`、`POST /api/queues/stop`。
* `POST /api/schedules`、`DELETE /api/schedules/{sched_id}`、`POST /api/schedules/{sched_id}/trigger`、`POST /api/schedules/{sched_id}/stop`。

### 适配器中心与在线目录（`adapters.py`）

* 本地三层管理：`GET /api/adapters`、`GET /api/adapters/{adapter_id}`、`POST /api/adapters/{adapter_id}`、`DELETE /api/adapters/{adapter_id}`、`POST /api/adapters/draft`、`POST /api/adapters/{adapter_id}/test`。
* 在线静态目录（`GameAutomationBox-Adapters`）：`GET /api/adapters/catalog?refresh=false`、`POST /api/adapters/catalog/{adapter_id}/install`（本机独占，校验 SHA256 与 `min_gab_version`）、`DELETE /api/adapters/catalog/{adapter_id}`（本机独占）。

### 远程访问与配对（`remote.py`）

* 公开握手与认证：`GET /api/remote/handshake`（协议版本、`server_id`/`server_name`、能力声明）、`GET /api/remote/auth-status`、`POST /api/remote/auth`、`POST /api/remote/pair`、`POST /api/remote/logout`。
* 远程配置、配对与防火墙：`GET /api/remote/info`（支持 `?refresh=true` 跳过网卡/防火墙短 TTL 缓存实时探测，并返回 `daily_report_enabled`/`daily_report_time`）、`POST/PUT /api/remote/config`（含端口、网卡绑定、多自定义地址、CORS 开关与每日日报开关/时间，非法 `HH:MM` 返回 `400`）、`POST /api/remote/generate-pin`、`POST /api/remote/pairing-qr`（支持 `mode="pwa" | "app"` 双模配对与 `gab://pair` 多候选地址载荷）、`POST /api/remote/firewall-allow`（同时返回最新 `firewall` 状态）、`POST /api/remote/firewall-revoke`（同时返回最新 `firewall` 状态）、`POST /api/remote/restart-server`（返回 `target_port`/`port_changed`）。
* 离线通知箱与运行日报（需常规鉴权，非公共路径）：`GET /api/remote/inbox`（支持 `since_seq`/`limit`/`kind` 增量同步，返回 `latest_seq`/`has_more`/`items`；`since_seq=0` 取最新尾页，`since_seq>0` 按游标顺序翻页）、`POST /api/remote/inbox/daily-report`（请求体 `date`/`force`，生成或刷新指定日期日报，非法日期返回 `400`）；`GET /api/remote/handshake` 的 `capabilities` 额外声明 `offline_inbox` 与 `calendar_sync_manifest`。
* 已授权设备会话管理（本机独占）：`GET /api/remote/devices`、`DELETE /api/remote/devices/{device_id}`、`POST /api/remote/devices/revoke-all`。

## 5. 实时推送与轮询降级契约

* **WebSocket `GET /ws`**：连接建立后立即推送首帧 `{"type": "init_logs", "data": {...}}`，包含 `logs`（最近 300 条）、`running_tools`、`queue_state`、`schedule_states`、`shutdown_remaining_seconds`。
* **增量广播事件**：`log`、`logs_cleared`、`monitor_tick`、`status_change`、`queue_update`、`schedule_update`、`anomaly`、`process_refresh`、`shutdown_countdown`、`tool_update_progress`（实时推送工具更新阶段、进度、速率、可取消状态与同目录兄弟 `sibling_tool_ids`）、`tool_install_progress`（实时推送上游 `.zip` 下载安装阶段、进度、线路与可取消状态）、`remote_inbox_updated`（携带 `latest_seq` 与 `item`，供移动端按 `id` 幂等 upsert）。
* **HTTP 轮询降级**：`GET /api/events/poll` 返回 `logs`（最近 200 条）、`running_tools`、`queue_state`、`schedule_states`、`shutdown_remaining_seconds`、`tool_updates`、`tool_installs`；当 WebSocket 不可用或断线时前端自动切换轮询（远程鉴权规则与普通 `/api/*` 一致，如需可附带令牌）。

## 6. 变更纪律

* 新增或修改路由时同步更新本文件路由分组与鉴权说明、补充对应后端/前端契约测试，并确保 `audit_repo.py --scope global` 与 Pyrefly 零告警。
* 严禁在路由层按具体工具 ID 或硬编码端口编写特化分支；工具能力差异一律通过适配器 YAML 契约表达。
