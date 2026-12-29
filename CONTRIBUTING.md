# MANGA 开发与贡献指南

MANGA 已有可运行的桌面应用与按需运行的构建检查，尚未对外发布正式版，产品验收尚未完成。先读 [AGENTS.md](AGENTS.md) 和[文档导航](docs/README.md)，再按任务进入专题。首次定位项目请查[仓库地图](docs/dev-rules/repo-map.md)。

## 完成一次变更

1. 阅读[本地工作记录](docs/dev-rules/worklog.md)，对照需求确认本次目标和可复现的验收场景。
2. 阅读受影响规则、设计、代码与测试，核对[已确认决定](docs/decisions/confirmed-decisions.md)。
3. 按[开发流程](docs/dev-rules/development-workflow.md#change-loop)从最新 `local` 开工。修改范围清晰的小任务可以在本机主线完成，独立任务使用短分支。
4. 运行 `node scripts/quick-gate.mjs`，按变更补足验证，按 [REVIEW](REVIEW.md) 核对证据。明确暂存路径，执行 `git diff --cached --check` 和 `git commit -s`。交付结果写在本地，跨会话事项记入工作记录。

## 环境与命令

前置：使用 `.node-version` 指定的 Node.js 24.19+，在仓库根执行 `pnpm install`。开发宿主：`pnpm dev`。

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | 以独立开发 Profile 启动 Electron 宿主 |
| `node scripts/quick-gate.mjs` | 日常快速门禁（约 5 分钟内）：`verify --skip-tests`、与改动相关的测试、点名的打包烟测阶段 |
| `node scripts/verify.mjs` | 脚本语法、文档、公开内容、依赖方向、类型检查、全部 Vitest 及必要回归（`pre-push` 与 CI 共用） |
| `node scripts/stage.mjs gate` | 依赖审计、静态验证、测试、打包烟测与报告。加 `--full` 运行安装演练和性能基准 |
| `node scripts/stage.mjs package` / `python scripts/local_install.py install` | 构建正式版安装包 / 将已验证的版本安装到当前用户的 MANGA |
| `node scripts/check-docs.mjs` | 仅文档检查 |
| `node scripts/check-publication.mjs` | 工作树与暂存内容的路径、凭据和私有文件检查 |

详细入口见[仓库地图](docs/dev-rules/repo-map.md)、[质量门禁](docs/dev-rules/quality-gates.md)。

## 协作与发布

远端仅在明确指定展示或发布时使用。日常验收依赖本地命令。

项目采用 [MIT](LICENSE)。提交贡献须具有相应权利；签名及分发方式见[发布规则](docs/dev-rules/git-and-github.md#release-build-check)。第三方依赖按其许可证保留必要声明（见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)），项目许可证不改变依赖义务。安全问题通过[私密漏洞报告](SECURITY.md)提交。
