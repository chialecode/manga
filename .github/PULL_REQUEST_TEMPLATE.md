Closes #

## 做了什么

<!-- 具体触发、改动后行为和范围；关联需求、AT/POC 与相关决定。文档有变化就链接正本，没有变化说明理由。 -->

## 验证

<!-- 实际执行的命令、版本与结果；证据链接；合成样本与真实服务、真实资料分开写；没运行的写 not-run 和原因。 -->
<!-- 请全部使用普通列表 `- `，不要在 PR 正文里写任务复选框（CI 结果由 GitHub Checks 原生追踪，避免已合并 PR 残留未勾任务计数）。 -->

- 通过：`node scripts/quick-gate.mjs`
- not-run：<项与原因，无则删>

## 风险

<!-- 公共 API、数据/迁移、权限、插件、模型/外部服务、平台或 UI 的影响与恢复方式；是否碰了高风险清单（docs/dev-rules/development-workflow.md#high-risk），碰了就加 risk:high 标签。 -->

风险等级：低风险 / 高风险（选一，删掉另一项；高风险需加 `risk:high` 标签，完成审核前本机 dev 安装并等用户测试后合并）

每个提交都带 `Signed-off-by`（`git commit -s`，本仓 hook 会自动补）。
