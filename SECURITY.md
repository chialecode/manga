# MANGA 安全报告

请通过维护者提供的私密渠道提交可能涉及凭据泄露、越权访问、任意代码执行或用户数据损失的问题，避免在公开 Discussions 中披露可利用细节、真实密钥或私人内容。

报告应说明受影响提交或发行版本、前提、复现步骤、影响和可用的合成样本。若已暴露有效凭据，先撤销或轮换；仅删除 Git 中的文本不能使泄露的凭据失效。

项目处于开发期。手动触发的 [Release Build Check](.github/workflows/release.yml) 在主分支执行只读构建验证，产物保留 7 天，正式发布需单独授权。维护范围为当前代码和配置。

产品数据与权限要求见 [数据与安全规则](docs/dev-rules/data-and-security.md)，仓库配置和发布未决项见 [Git 与 GitHub 协作规则](docs/dev-rules/git-and-github.md)。
