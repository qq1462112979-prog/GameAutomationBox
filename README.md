# GameAutomationBox (GAB)

面向 Windows 二游自动化日常脚本的统一管理、调度与防卡死监控控制台。

## 核心架构

- **后端引擎 (`gab/`)**：FastAPI + Uvicorn 提供 REST API、WebSocket 实时事件推送与 PWA 远程访问鉴权，集成游戏/模拟器生命周期治理、双通道日志 Watchdog、任务流水线与 Windows 任务计划程序托管。
- **统一适配器体系 (`gab/adapters/`)**：通过声明式 YAML（`gab/adapters/specs/*.yml`）定义目录识别、CLI 参数、日志关键词、Web 端口守护与关联进程指纹，内核零特判。
- **前端界面 (`gab/web/`)**：PC 端采用原生 ES Modules + Design Tokens（`tokens.css`），移动端提供独立 PWA 控制台（`/m`）。
- **原生桌面壳 (`src-tauri/`)**：Tauri v2 WebView2 无边框容器，支持原生子 WebView 接管第三方脚本前端。

## 环境安装与运行

```powershell
# 1. 安装 Python 依赖
py -m pip install -r requirements.txt

# 2. 启动 GAB（或双击 start_gab.bat）
py run_gab.py
```

## 质量校验与打包

```powershell
# 后端单元测试
py -m unittest discover -s tests -v

# 前端 ES Module 语法与样式规范检查
py .agents/skills/gab-frontend-guard/scripts/check_frontend.py --all-js

# 仓库架构与防腐审计
py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope global

# 构建 Tauri 原生桌面壳与便携压缩包
py scripts/build_desktop.py
py scripts/build_release.py --zip
```

开发流程与工作区规范详见 [`WORKFLOW_GUIDE.md`](./WORKFLOW_GUIDE.md) 与 [`AGENTS.md`](./AGENTS.md)。
