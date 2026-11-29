# GameAutomationBox (GAB) 项目开发、打包与发布流程速查手册

> 本手册用于日常开发与发版复习，涵盖**环境隔离、版本号规范、打包分工、Git 提交与 GitHub Release 发布、以及 Issue 迭代管理**的完整标准流程。

---

## 一、双环境隔离原则（日常使用与开发互不干扰）

1. **开发迭代环境**：`j:\GameAutomationBox\`
   * 平时在这里改代码、调试新功能、提交 Git。
   * 运行方式：`F:\python\python.exe run_gab.py`（或双击 `start_gab.bat`）。
2. **日常生产环境**：将打包产出目录 `dist/GameAutomationBox_vX.Y.Z/` 复制到独立文件夹（如 `D:\GameAutomationBox\`）。
   * 平时直接双击 `GameAutomationBox_Server.exe` 跑日常（已内置 UAC 管理员提权与无黑框静默启动）。
   * 它的配置文件 `data/gab_config.json` 与开发目录彻底隔离；初次迁移或后续备份时，只需复制 `data/gab_config.json` 即可。

---

## 二、版本号规范（语义化版本 `X.Y.Z`）

* **命名格式**：`主版本号.次版本号.修订号`（例如 `0.1.1`）
  * **修订号 `+1`（`0.1.1 -> 0.1.2`）**：修 Bug、小优化、文档或细节调整。
  * **次版本号 `+1`（`0.1.1 -> 0.2.0`）**：新增完整功能、新适配游戏、界面大升级。
  * **主版本号 `+1`（`0.x.y -> 1.0.0`）**：架构彻底定型、首个正式大版本里程碑。
* **发版前需保持同步的 5 处版本号**：
  1. `package.json` 中的 `"version"`
  2. `pyproject.toml` 中的 `version`
  3. `src-tauri/Cargo.toml` 中的 `version`
  4. `src-tauri/tauri.conf.json` 中的 `"version"`
  5. `gab/web/index.html` 顶栏版本徽章（如 `v0.1.1`）

---

## 三、构建与打包三层分工

| 场景 | 执行方式 | 作用说明 |
| :--- | :--- | :--- |
| **前端样式 / ES Module 修改后** | 运行 `py .agents/skills/gab-frontend-guard/scripts/check_frontend.py` | 校验原生 ES Module 语法与 Design Token / 零内联样式规范（不再使用 Tailwind 构建） |
| **局部 / 全局架构体检** | 运行 `py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope global` | 检查模块体量阈值、依赖对齐、版本号同步、废弃文件与文档一致性 |
| **改了桌面窗口外观/图标/Tauri 壳** | 运行 `F:\python\python.exe scripts/build_desktop.py` | 调用 Rust/Cargo 重新编译 `bin/GameAutomationBox.exe` |
| **正式出包（绿色便携版）** | 运行 `F:\python\python.exe scripts/build_release.py --zip` | 自动读取版本号，封装后端与资源至 `dist/GameAutomationBox_vX.Y.Z/` 并同步生成 `.zip` |

> 注：`build/`、`dist/`、`*.spec` 均已加入 `.gitignore`，不会污染 Git 仓库。

---

## 四、标准开发与发版工作流 (SOP)

### 阶段 A：日常小步迭代（改完一个小功能就做一次）
1. 修改代码并本地启动测试确认正常。
2. 更新 `CHANGELOG.md`（若为重要变更）。
3. 核对变更并精确暂存提交（避免误把其他未完成改动一并提交）：
   ```bash
   git status -s
   git add <本次改动的文件路径>
   git commit -m "简明描述本次改动（如：Fix #12 修复某脚本日志判定）"
   git push origin main
   ```

### 阶段 A+：多窗口并行开发（Git Worktree 隔离模式）
当需要同时开多个对话窗口开发不同 Issue / 模块时，严禁共用同一个主仓库目录直接改码，统一采用「一窗口一目录一分支」：
1. **为新窗口创建独立 Worktree**（默认隔离在仓库外部的 `../_worktrees/<仓库名>/<任务名>`）：
   ```powershell
   py "$env:USERPROFILE\.gemini\config\skills\git-worktree-workflow\scripts\wt.py" new issue-7
   ```
2. **在新窗口中打开隔离目录**（例如 `j:\_worktrees\GameAutomationBox\issue-7`）独立编辑、运行 `py -m unittest discover -s tests -v` 与 `py .agents/skills/gab-frontend-guard/scripts/check_frontend.py` 并提交。
   * 注：`bin/`、`data/` 等 `.gitignore` 忽略的本地运行产物不会自动进入 Worktree，跑单元测试无影响；如需启动桌面壳可按需参考主目录配置。
3. **合并回主分支并清理**：回到主仓库目录 `j:\GameAutomationBox` 执行合并收尾，并在 `main` 复跑完整校验后再 `git push origin main`：
   ```powershell
   py "$env:USERPROFILE\.gemini\config\skills\git-worktree-workflow\scripts\wt.py" finish issue-7
   ```

### 阶段 B：阶段性发版（准备推出新版本如 `v0.2.0`）
1. **跑通全局架构与质量审计**：确认 `unittest`、`check_frontend.py --all-js`、`audit_repo.py --scope global` 全部通过。
2. **统一更新版本号**：运行 `py scripts/bump_version.py X.Y.Z` 同步更新 5 处版本号文件，并补充 `CHANGELOG.md`。
3. **精确暂存并提交定版代码**（严禁使用 `git add .` 误吞未确认改动）：
   ```bash
   git status -s
   git add package.json pyproject.toml src-tauri/Cargo.toml src-tauri/tauri.conf.json gab/web/index.html CHANGELOG.md
   git commit -m "发布 v0.2.0"
   git push origin main
   ```
4. **打上版本标签并推送**：
   ```bash
   git tag -a v0.2.0 -m "GameAutomationBox v0.2.0"
   git push origin v0.2.0
   ```
5. **本地一键打包**：
   ```bash
   F:\python\python.exe scripts/build_release.py --zip
   ```
6. **发布 GitHub Release**：
   ```bash
   gh release create v0.2.0 "dist/GameAutomationBox_v0.2.0.zip" --title "GameAutomationBox v0.2.0" --notes "本次更新说明"
   ```

---

## 五、常用 Git 速查命令

* 查看状态与分支领先情况：`git status -sb`
* 查看最近提交与标签位置：`git log -n 10 --oneline --decorate`
* 查看所有已打的版本标签：`git tag -l`
* 查看远程仓库地址：`git remote -v`

---

## 六、后续迭代进度管理：Issue + Milestone 工作法

1. **用 GitHub Issues 记录待办**：
   * 发现 Bug（如看门狗误判）或想到新点子（如适配新游戏）时，先在 GitHub 仓库的 **Issues** 里建一张卡片记下来，打上 `bug` 或 `enhancement` 标签，避免想做的功能遗忘或散落在聊天记录里。
2. **用 Milestone（里程碑）规划版本**：
   * 在 Issues 中创建一个里程碑（例如 `v0.2.0`），把下一版打算集中解决的 Issue 关联进去，即可直观看到当前版本还剩多少任务。
3. **提交代码自动关闭 Issue**：
   * 当某个 Issue（例如 `#3`）修改完成后，在 `git commit` 信息里带上 `Fix #3` 或 `Close #3`，推送到 GitHub 后该 Issue 会**自动关闭**并与这次代码修改绑定，方便日后追溯。

