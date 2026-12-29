# GameAutomationBox (GAB) 项目开发、打包与发布流程速查手册

> 本手册用于日常开发与发版复习，涵盖**环境隔离、版本号规范、打包分工、Git 提交与 GitHub Release 发布、以及 Issue 迭代管理**的完整标准流程。

---

## 一、双环境隔离原则（日常使用与开发互不干扰）

1. **开发迭代环境**：本地 Git 仓库目录。
   * 平时在这里改代码、调试新功能、提交 Git。
   * 首次初始化运行 `setup_env.bat`（自动创建 `.venv` 并安装 `requirements.txt`，同时按需准备桌面壳与根启动器）。
   * 日常启动：`py run_gab.py`（或双击 `start_gab.bat` / 根目录 `GameAutomationBox.exe`）。
2. **日常生产环境**：将打包产出目录 `dist/GameAutomationBox_vX.Y.Z/` 复制到独立文件夹（与开发仓库隔离）。
   * 便携发布版采用**版本子目录 + 根启动器**布局：根目录 `GameAutomationBox.exe`（固定入口，UAC 提权与无黑框启动）读取 `current.txt` 指向的 `versions/vX.Y.Z/` 版本目录并拉起内部 `GameAutomationBox_Server.exe`，自更新时原子切换 `current.txt`，实现无锁切换与回滚。
   * 配置文件固定锚定根级 `data/gab_config.json`，与开发目录彻底隔离；初次迁移或后续备份时，只需复制 `data/gab_config.json` 即可。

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
  5. `gab/web/index.html` 顶栏版本徽章（如 `vX.Y.Z`）
* **Android 远端壳可选同步（涉及移动端迭代时）**：
  * `mobile/package.json` 中的 `"version"`
  * `mobile/android/app/build.gradle` 中的 `versionName` 与递增 `versionCode`

---

## 三、构建与打包三层分工

| 场景 | 执行方式 | 作用说明 |
| :--- | :--- | :--- |
| **前端样式 / ES Module 修改后** | 运行 `py .agents/skills/gab-frontend-guard/scripts/check_frontend.py --strict` | 校验原生 ES Module 语法与 Design Token / 零内联样式规范（不再使用 Tailwind 构建） |
| **局部 / 全局架构体检** | 运行 `py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope global` | 检查模块体量阈值、依赖对齐、版本号同步、废弃文件、开源卫生与文档一致性 |
| **改了桌面窗口外观/图标/Tauri 壳/根启动器** | 运行 `py scripts/build_desktop.py` | 同时编译 Tauri 原生桌面壳（`bin/GameAutomationBox.exe`）与 `src-launcher` 根启动器（`bin/GameAutomationBox_Launcher.exe` 并同步至根目录 `GameAutomationBox.exe`） |
| **正式出包（绿色便携版）** | 运行 `py scripts/build_release.py --zip` | 自动读取版本号，封装后端与资源至 `dist/GameAutomationBox_vX.Y.Z/`（含 `versions/vX.Y.Z/` + `current.txt` 布局）并同步生成 `.zip` 与 `.sha256` 摘要 |
| **构建 Android 远端控制 APK** | 运行 `py scripts/build_android.py`（可附加 `--install --device <adb>`） | 构建 `frontend/dist-mobile/`、执行 `cap sync android` 并经 Gradle 编译 `dist/GameAutomationBox-Remote-vX.Y.Z-debug.apk`（不打包运行内核） |
| **一键部署到本机日常目录** | 双击 `rdp-deploy.cmd`（依赖上游 `repo-deployer >= 0.3.0`） | 读取入库部署契约 `.deployer.json` 与本机私有覆盖 `.deployer.local.json`（仅填 `target_dir`，已入 `.gitignore`），自动构建便携版并以 `safe` 模式原子同步至本机日常运行目录，无损保留 `data/` 与 `tools/` |

> 注：`data/`、`tools/`、`build/`、`dist/`、`*.spec` 均已加入 `.gitignore`，不会污染 Git 仓库。

---

## 四、标准开发与发版工作流 (SOP)

### 阶段 A：日常小步迭代（改完一个小功能就做一次）
1. 修改代码并本地启动测试确认正常。
2. 更新 `CHANGELOG.md`（若为重要变更）。
3. 核对变更并精确暂存提交（避免误把其他未完成改动一并提交）：
   ```powershell
   git status -s
   git add <本次改动的文件路径>
   git commit -m "简明描述本次改动（如：Fix #12 修复某脚本日志判定）"
   git push origin main
   ```

### 阶段 A+：多窗口并行开发（Git Worktree 隔离模式）
当需要同时开多个对话窗口开发不同 Issue / 模块时，严禁共用同一个主仓库目录直接改码，统一采用「一窗口一目录一分支」：
1. **为新窗口创建独立 Worktree**（默认隔离在仓库外部的 `../_worktrees/<仓库名>/<任务名>`）：
   ```powershell
   git worktree add ../_worktrees/GameAutomationBox/issue-7 -b issue-7
   ```
2. **在新窗口中打开隔离目录**独立编辑、运行 `py -m unittest discover -s tests -v` 与 `py .agents/skills/gab-frontend-guard/scripts/check_frontend.py --strict` 并提交。
   * 注：`.venv/`、`bin/`、`data/` 等 `.gitignore` 忽略的本地运行产物不会自动进入 Worktree，跑单元测试无影响；如需启动桌面壳可按需参考主目录配置或重新运行 `setup_env.bat`。
3. **合并回主分支并清理**：回到主仓库目录执行合并收尾，并在 `main` 复跑完整校验后再 `git push origin main`：
   ```powershell
   git worktree remove ../_worktrees/GameAutomationBox/issue-7
   git branch -d issue-7
   ```

### 阶段 B：阶段性发版（准备推出新版本如 `X.Y.Z`）
1. **跑通全局架构与质量审计**：确认 `unittest`、`check_frontend.py --strict`、`audit_repo.py --scope global --ci` 全部通过，且远端 CI 任务 `python-and-frontend-checks`、`tauri-rust-check`、`launcher-rust-test` 全部 `success`。
2. **统一更新版本号**：运行 `py scripts/bump_version.py X.Y.Z` 同步更新 5 处版本号文件，并补充 `CHANGELOG.md`。
3. **精确暂存并提交定版代码**（严禁使用 `git add .` 误吞未确认改动）：
   ```powershell
   git status -s
   git add package.json pyproject.toml src-tauri/Cargo.toml src-tauri/tauri.conf.json gab/web/index.html CHANGELOG.md
   git commit -m "发布 vX.Y.Z"
   git push origin main
   ```
4. **打上版本标签并推送**：
   ```powershell
   git tag -a vX.Y.Z -m "GameAutomationBox vX.Y.Z"
   git push origin vX.Y.Z
   ```
5. **本地一键打包**：
   ```powershell
   py scripts/build_release.py --zip
   ```
6. **发布 GitHub Release**：
   ```powershell
   gh release create vX.Y.Z "dist/GameAutomationBox_vX.Y.Z.zip" --title "GameAutomationBox vX.Y.Z" --notes "本次更新说明"
   ```

---

## 五、常用 Git 速查命令

* 查看状态与分支领先情况：`git status -sb`
* 查看最近提交与标签位置：`git log -n 10 --oneline --decorate`
* 查看所有已打的版本标签：`git tag -l`
* 查看远程仓库地址：`git remote -v`
* 查看 Worktree 列表：`git worktree list`

---

## 六、后续迭代进度管理：Issue + Milestone 工作法

1. **用 GitHub Issues 记录待办**：
   * 发现 Bug（如看门狗误判）或想到新点子（如适配新游戏）时，先在 GitHub 仓库的 **Issues** 里建一张卡片记下来，打上 `bug` 或 `enhancement` 标签，避免想做的功能遗忘或散落在聊天记录里。
2. **用 Milestone（里程碑）规划版本**：
   * 在 Issues 中创建一个里程碑（例如 `vX.Y.Z`），把下一版打算集中解决的 Issue 关联进去，即可直观看到当前版本还剩多少任务。
3. **提交代码自动关闭 Issue**：
   * 当某个 Issue（例如 `#3`）修改完成后，在 `git commit` 信息里带上 `Fix #3` 或 `Close #3`，推送到 GitHub 后该 Issue 会**自动关闭**并与这次代码修改绑定，方便日后追溯。
