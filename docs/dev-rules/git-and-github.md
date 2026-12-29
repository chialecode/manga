# Git 与 GitHub 协作规则

日常协作与验收见[开发流程](development-workflow.md#change-loop)。

<a id="workflow"></a>
## 1. 分支与提交

<a id="branches"></a>
### 1.1 分支

分支从本机 `local` 起步，单个任务可直接在本机主线完成。

<a id="commits"></a>
### 1.2 提交

- 消息用 Conventional Commits：`type(scope): 具体结果`，scope 可省略，正文可用中文；type 用 `feat`、`fix`、`docs`、`refactor`、`test`、`build`、`ci`、`chore`、`perf`。说明做了什么，避免 `update`、`fix bugs`、`done`；复杂提交正文写原因、验证、数据兼容和已知限制。
- 所有提交都带 DCO `Signed-off-by` 签名（A-43），使用本仓库的项目身份；本仓的 `prepare-commit-msg` hook 自动补签名，未启用 hook 时用 `git commit -s`。
- 提交前核对 `git diff`、新文件清单及归属，按路径或 hunk 暂存，再看 `git diff --cached` 与 `git diff --cached --check`；不要未经检查把全部未跟踪文件加入。依赖目录、构建包、真实库、私有配置不进入提交；多人/多 Agent 共享工作区时只提交本任务负责的内容。
- 保留已装提交的祖先关系，已共享的提交使用追加修复。

<a id="pr-and-merge"></a>
### 1.3 本地整合与展示同步

本地记录任务和审查结果。远端仅按用户指定展示快照或发布，重新添加远端本身不授权同步。展示时明确核对目标、分支、提交范围及公开内容，逐次显式指定目标。私密资料留在仓外。历史规则集和仓库设置记录供迁移参考，恢复远端时先核对是否适用。禁止默认推送全部分支、镜像推送或改写共享历史。

<a id="local-git"></a>
### 1.4 本地 Git 配置

本机主线为 `local`。从这里开始任务，按[开发流程](development-workflow.md#change-loop)整合和验证。`main` 与 `develop` 仅作为已有历史或显式同步目标。提交前按路径暂存，检查差异和 `git diff --cached --check`。本机用 `git commit -s`，作者、提交者、签署行统一使用项目身份。

```sh
git config --local user.name "MANGA"
git config --local user.email "developer@manga.invalid"
git config --local push.default nothing
git config --local core.hooksPath .githooks
```

## 2. CI 的范围与触发

[CI](../../.github/workflows/ci.yml) 和 [Release Build Check](../../.github/workflows/release.yml) 只接受无参数 `workflow_dispatch`。日常验收以本地命令为准。远端构建演练保留 `main` 限制、只读权限、签名隔离与产物验证，正式发布需单独授权。[Dependabot](../../.github/dependabot.yml) 的版本更新 PR 上限为 0。安全审计仍按项目的本地命令执行。

<a id="release-build-check"></a>
### 2.1 手动构建演练

工作流先检查工具链接和依赖，再在 `main` 上执行完整验证、签名、安装演练并保留 7 天制品。触发和权限边界由 `node scripts/check-workflows.mjs` 核对。

### 2.2 本机发布、发布授权与更新密钥轮换（A-125）

- **本机一键发布命令：** `node scripts/stage.mjs release` 在 `main` 分支、工作区干净、与 `origin/main` 同步且当前源码指纹的 `stage gate` 通过时运行，复用门禁打包产物生成 `dist/release/v0.1.x/` 下的 `manga-setup-0.1.x.exe`、`.blockmap`、`latest.yml`、`.sig`、`SHA256SUMS`、`RELEASE-NOTES.md` 与脱敏的 `release.json`，并在临时目录用测试安装身份完成升级演练与篡改拒绝演练。
- **发布授权** 仅在用户指明目标和版本后手动发布。
- **Ed25519 更新签名密钥与轮换步骤：** 正式版更新使用独立于第一方插件密钥的 Ed25519 密钥对（私钥 `%APPDATA%\manga-release\update-signing.key` 不入库并存入 GitHub `release` 环境 secret `MANGA_UPDATE_SIGNING_KEY_PEM`，公钥 `%APPDATA%\manga-release\update-signing.pub` 内置在 `packages/app-core/src/update/signature.ts` 的 `RELEASE_UPDATE_PUBLIC_KEYS`）。需要轮换更新密钥时，必须分两步过渡，避免已安装的旧版本无法校验过渡版本：
  1. **发布过渡版本 `v0.1.N`：** 生成新密钥对，把新公钥追加到 `RELEASE_UPDATE_PUBLIC_KEYS`（同时保留旧公钥），用**旧私钥**为 `v0.1.N` 签名并发布，使已安装的旧版本能够验证并升级到同时信任新旧公钥的 `v0.1.N`；
  2. **切换新私钥并移除旧公钥：** 更新本机 `%APPDATA%\manga-release\update-signing.key` 与 GitHub `release` 环境 secret `MANGA_UPDATE_SIGNING_KEY_PEM` 为新私钥；待用户升级到 `v0.1.N` 后（或旧私钥因泄露需立即作废时），从 `RELEASE_UPDATE_PUBLIC_KEYS` 移除旧公钥并用新私钥签发后续版本。


## 3. main Ruleset 与合并

本机任务按 `local` 的集成结果交付。

## 4. 仓库设置与安全

旧 [main 规则集](../../.github/rulesets/main.json)、[平台设置](../../.github/repository-settings.json)和 [Actions 策略](../../.github/actions-policy.json)供查证。展示仓库的实际配置由仓库维护者决定。签名密钥、远端权限与发布操作各自独立授权。

## 5. Dependabot 与低频操作

依赖审查在本地发起。自动版本更新 PR 已暂停。以下限制适用于用户明确发起的远端操作。

<a id="github-requests"></a>
### 5.1 GitHub 请求频率

`gh` 命令、GitHub API、网页操作，以及对 GitHub 远端的 `git fetch`、`pull`、`push`，都记在所选账号上，所有仓库、所有 Agent 共用。为降低被 GitHub 限流、标记或暂停的风险，按下面执行：

- **串行**：同一时间只发一个 GitHub 请求；不并行调用，不用 `&`、`xargs -P` 或并行工具调用批量发。
- **写操作有间隔、有上限**：建、改、关 issue 或 PR，评论、打标签、合并、重跑 CI、发版都算写操作。相邻两次至少间隔 10 秒，一个任务累计不超过 20 次；一次要处理 10 个以上 issue 或 PR 的批量整理，先征得用户同意再分批做。不自动循环开关 PR、刷标签或发相同评论。
- **不轮询**：不运行 `gh pr checks --watch`、`gh run watch` 等长挂命令，不写循环查询，不建定时查询 GitHub 的任务。查同一个 PR 的 CI 状态，相邻至少间隔 5 分钟，等待期间先做别的事；超过 1 小时仍没有结果，停止查询并告知用户。
- **读请求合并、复用**：一次 `--json` 取齐所需字段；本地 Git 或已有输出里有的信息不再查远端；列表查询加 `--limit`，不用 `--paginate` 遍历全部 issue、PR 或 Actions 记录。
- **Git 远端** 只按用户明确指定的展示或发布任务执行，优先使用已有本地信息。
- **出错即停**：遇到 403、429、`rate limit`、`secondary rate limit`、`abuse`，或账号被标记、暂停的提示，立即停止全部 GitHub 请求，不自动重试，不换账号或令牌绕过，把发生时间和错误信息报告给用户。
- **账号被标记或暂停后**：停止相关自动化，保留任务时间和错误信息，通过 GitHub 官方支持处理。

这些措施减少无效请求和写入，不能保证账号不会被风控标记。GitHub 未公布一个可保证免于反 spam 审查的请求频率；API 限流额度也不是反 spam 安全额度。

## 6. 文档托管与导航约定

早期仅作准备且未启用 Space 连接的 GitBook 胶水文件（`.gitbook.yaml` 与 `docs/SUMMARY.md`）已随 Gen-2 文档治理收敛退役；当前统一以 [`docs/README.md`](../README.md) 为仓库内唯一文档导航正本，不再维护第二套手工目录。若未来决定接入外部文档站，须先在本地明确目标站点、同步方式与单向只读边界，且不得削弱 `main` 分支保护规则。

## 7. 平台说明

- [GitHub REST API 最佳实践](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)：串行请求、变更间隔和限流处理。
- [GitHub Rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)：规则、绕过与执行范围。
- [Dependabot 配置](https://docs.github.com/en/code-security/dependabot/working-with-dependabot/dependabot-options-reference)：分组、计划、rebase 与 PR 上限。

每次推送前，除统一验证外，还须按 [公开内容门禁](quality-gates.md#11-公开内容检查)核对待推送提交、文件名、文档/证据与暂存内容，清理外部工程参考叙述、私密材料和本机专属信息。自动检查只覆盖明确规则，不能替代该语义审查。
