---
name: gab-legacy-governance
description: >-
  Use this skill periodically (e.g., after major refactors, feature milestones,
  or when legacy compatibility code conflicts with new architecture) to run
  targeted legacy-contract consolidation in GameAutomationBox (GAB): retiring
  deprecated fields into single-entry migrations, unifying dual-maintained
  registries into a single source of truth, and adding anti-regression tests.
---

# GAB 历史遗留契约定向治理 SOP (Legacy Governance & Consolidation)

本技能用于替代“推倒重来式大重构”，通过**高信噪比、低回归风险的 4 步定向收敛**，定期消除迭代过程中积累的“僵尸配置复活”“双头维护脱节”“新旧机制冲突”与“高频热点文件膨胀”。

> **与 `gab-architecture-audit` 的职责分工**：
> - `gab-architecture-audit` 负责自动化静态体检（行数阈值、版本同步、废弃文件、文档死链、`shell=True`）；
> - `gab-legacy-governance` 负责语义层与架构契约层的深度定向收敛。

---

## 何时触发

1. 完成重大架构/特性重构（如两级管理拆分、新驱动/适配器体系上线）之后；
2. 线上或日常使用中暴露出“旧字段覆盖新逻辑”“两处枚举/白名单不同步”等症状；
3. `audit_repo.py --scope global` 提示核心活跃文件持续超过 800 行，且存在历史兼容分支堆积时。

---

## 四步定向治理工作流

### 第 1 步：废弃字段清点与单入口迁移收敛（杜绝僵尸字段在业务层复活）

1. 检索全库已标记废弃或历史兼容的字段与枚举：
   ```powershell
   Get-ChildItem -Path "gab" -Recurse -Include *.py,*.js | Select-String -Pattern "已废弃|deprecated|legacy|兼容旧版|兼容早期"
   ```
2. 对每个命中的废弃字段，核查所有读取点：
   - **目标状态**：历史数据迁移逻辑**只允许存在于配置加载入口**（如 `gab/core/config.py` 的 `_load_or_create_default` / Schema Migration），加载时自动把旧字段归并到新契约并清洗归零；
   - **禁止状态**：在 `runner.py`、`game_env.py`、`process_monitor.py`、路由或前端视图中散落 `if legacy_field:` 覆盖逻辑。
3. 核查并确认现有用户 `data/gab_config.json` 仍可平滑迁移，不丢失有效配置。

### 第 2 步：双头维护规则排查与单一事实源收拢（Single Source of Truth）

重点排查以下易产生“意外解耦 / 功能重复”的跨模块同步点：

1. **进程/驱动/适配器特征**：驱动能力（`emulator_driver.py`）与监控清理（`process_monitor.py`、`game_env.py`）是否共用同一份进程定义，无各自手写名单；
2. **枚举与别名映射**：策略别名（如 `success_map` / `fail_map`）、执行模式、状态枚举是否同时在后端模型、服务层和前端 JS 重复硬编码；
3. **默认配置与表单回退**：前端新建表单/弹窗里的默认参数是否与后端 Pydantic 模型或适配器 `default_*` 发生漂移；
4. **重复清理/判定逻辑**：不同模块对同一实体（如游戏进程、工具实例、端口占用）是否存在相互矛盾的判定顺序。

处置原则：保留**唯一权威定义源**，其余消费方改为委托调用或通过 `/api/state` 下发权威计算字段（参考 `effective_execution_mode` 范式）。

### 第 3 步：按“变更热度”渐进拆解超长模块（拒绝为拆而拆）

1. 先运行全局审计识别 `>800` 行文件：
   ```powershell
   py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope global
   ```
2. 结合近期提交热度筛选优先目标（`git log -n 30 --stat`）：
   - **高变更热度 + >800 行**（如近期频繁改动的监控、驱动模块）：按单一职责抽离独立子模块，保留门面导出兼容外部引用；
   - **低变更热度 + 运行稳定**：暂缓拆解，留待下次有真实功能迭代时顺手拆分，避免无意义扰动。
3. 凡发生模块新增、拆分或删除，必须同步更新根目录 `AGENTS.md` 第 1 节代码地图。

### 第 4 步：防回退契约测试与门禁固化

1. 为每一处本次收敛的“单一事实源”和“废弃字段隔离”补写最小可验证单元测试（放入 `tests/`），明确断言：
   - 旧配置经加载迁移后正确映射到新契约；
   - 废弃字段或低优先级配置无法覆盖权威分类/状态；
   - 聚合字典/枚举与唯一事实源严格相等。
2. 如发现可静态检测的通用反模式，顺手补充到 `.agents/skills/gab-architecture-audit/scripts/audit_repo.py` 作为长期红线。
3. 执行完整收尾校验：
   ```powershell
   py -m compileall -q gab run_gab.py tests
   py -m unittest discover -s tests -v
   py .agents/skills/gab-frontend-guard/scripts/check_frontend.py --all-js
   py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope global
   ```

---

## 治理纪律

- **严禁一次性无范围大重写**：每次治理应对应一个明确范围的 GitHub Issue，控制在可完整测试回归的粒度内；
- **并行隔离**：开新对话处理治理 Issue 时，遵循 `git-worktree-workflow` 独立分支/目录推进；
- **先测后删**：移除任何历史兼容分支前，先确认加载迁移与单元测试已覆盖旧配置形态。
