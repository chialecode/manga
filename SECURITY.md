# MANGA 安全报告

请通过 GitHub 私密漏洞报告提交可能涉及凭据泄露、越权访问、任意代码执行或用户数据损失的问题，避免在公开 Discussions 中披露可利用细节、真实密钥或私人内容。

报告应说明受影响提交或发行版本、前提、复现步骤、影响和可用的合成样本。若已暴露有效凭据，先撤销或轮换；仅删除 Git 中的文本不能使泄露的凭据失效。

项目处于开发期，尚未对外发布正式版。GitHub Actions 每周一在 `main` 上执行只读 `Release Build Check`（[release.yml](.github/workflows/release.yml)）：无新提交的空闲周跳过重型 Windows 构建，仅运行随包工具链接预检与依赖漏洞审计；有新提交或手动触发时构建、签名、演练并保留 7 天制品，不自动创建标签或发布 GitHub Release（对外正式发布须经人工授权执行）。维护范围为当前主分支内容及配置，不声明未发布版本的安全支持期限或响应 SLA。普通缺陷和设计建议请在仓库 Discussions 提出；Issues 与 PR 只接受协作者创建。

产品数据与权限要求见 [数据与安全规则](docs/dev-rules/data-and-security.md)，仓库配置和发布未决项见 [Git 与 GitHub 协作规则](docs/dev-rules/git-and-github.md)。
