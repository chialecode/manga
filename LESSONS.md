# 教训

开发中踩过、值得后来者避开的坑。每条：**规则** → 原因 → 证据（PR 号或日期）→ 出现次数。出现 3 次的提升进[开发规则](docs/dev-rules/development-workflow.md#lessons)或 [AGENTS](AGENTS.md)，并从这里删除。对其他项目也适用的教训，去那些仓库开 issue 分享。

## 本机环境

- **从 Agent 命令里启动常驻程序要先脱离作业对象。** Agent 的命令沙箱结束时会结束作业里的全部进程，托盘常驻的开发版会被一起关掉；`install-dev` 先请桌面外壳 `explorer.exe` 启动并核实父进程，记录 `viaShell` 与 `inJob`。证据：A-135，2026-11-22。出现 1 次。
- **在 Windows 上用脚本改文本文件要保留原换行符。** Python 的 `Path.write_text` 等默认按平台换行，会把整个文件的 LF 换成 CRLF，文档检查与源码匹配型测试随之失败。读写用字节或显式指定换行。证据：2026-11-24 另一个项目。出现 1 次。
- **中文 Windows 的默认代码页（cp936）会让文本模式子进程解码失败。** 调用 `git`、`gh` 取输出时显式指定 UTF-8。证据：2026-11-24 另一个项目。出现 1 次。

## 测试与 CI

- **测试里不要写死会过期的日期。** 固定的过期时间、证书有效期或“未来”日期到期后测试会突然失败；用相对当前时间计算。同一测试里一条记录按时钟写入、另一条写死“更晚”的日期来比新旧，也会在那一天之后翻转；“更晚”从前一条记录的时间往后推。证据：2026-11-24 另一个项目的 CI；`virtual-entry-resolver` 的多版本用例在 2026-12-01 起在 `main` 上失败。出现 2 次。
- **测试临时目录要随夹具清理。** 一次完整的测试曾在系统临时目录留下多个 `manga-*` 目录；夹具统一带清理，阶段入口在 Vitest 前后数目录，多出来算失败。证据：原 LOOP-25、LOOP-28。出现 2 次。
- **改测试名时同步 `scripts/stage/gate.json` 里引用它的必需用例。** 必需用例按测试全名的正则匹配，改名后匹配不到就是 `not-run`，`stage test` 与每周发布的 `check` 都会失败；改名后跑一次 `node scripts/stage.mjs test` 看有没有没被接受的用例。证据：#28 为 A-136 改名后连续两周没有发布，[#94](https://github.com/chialecode/manga/issues/94)。出现 1 次。
- **失败时故意保留的诊断目录不能再算成遗留目录。** 否则真正的失败原因被“临时目录没清理”盖住；失败输出先列失败的测试和没被接受的用例。证据：[#94](https://github.com/chialecode/manga/issues/94)。出现 1 次。
- **叠在别的 PR 上的 PR 拿不到 `repository-quality`。** CI 只对目标为 `main` 的 PR 运行，叠放的 PR 只有 DCO；验证证据写明这一点，等下层合并、改指 `main` 后再看 CI，不要把“没有失败的检查”当成通过。证据：#173、#174，2026-12-01。出现 1 次。
- **拿来对比“没有再变”的基准值，要等它真正定下来再读。** 等到的是中途可见的东西（文字层已插进页面）、而计数在之后才加一时，慢的机器上读到的是旧值，随后的“没有变化”断言就失败；先等基准值到达预期再记下。证据：`renderer-regressions` 的 PDF 用例，2026-12-01 先在一次全量 pre-push、再在 #175 的 CI 里失败，#177 修正。出现 2 次。

## 界面

- **对话框不要画在自己管焦点与悬停的容器里面。** React 门户把对话框的事件沿 React 树冒泡回容器，容器的 `onFocus`、指针进出把对话框当成自己的一部分：右侧把手在粗剪对话框打开与关闭后都收不回去。让对话框画在容器之外、由容器按请求打开。证据：#174 审查，2026-12-01。出现 1 次。
- **`--color-muted` 是背景色，次要文字用 `--color-subtle`。** 名字像文字颜色，用错了在浅色主题里几乎看不见。证据：#174，2026-12-01。出现 1 次。
- **“只处理一次”的请求编号要单调递增，不能从上一个状态 +1。** 请求用完后状态被清空，下一个又从 1 开始，而一直挂着的接收方记着“1 已处理”，新请求就被静默丢掉；用 `useRef` 计数器发号。接收方也要在列表每次重读时再找一次，不能只看条数（换了范围、条数相同就不再找）。证据：#175，2026-12-01。出现 1 次。
- **画进另一个窗口的元素不要用 `instanceof` 判断类型，也不要只在 `window` 上监听。** 用 `createPortal` 画进 `window.open` 打开的窗口时，元素由那个窗口创建，`el instanceof HTMLElement` 为假、`document.activeElement` 看不到它、`window` 上的按键与输入法事件收不到；按 `tagName` 或 `nodeType` 判断，监听挂在元素所在窗口（`ownerDocument.defaultView`）或所有打开的窗口上，写剪贴板用那个窗口的 `navigator.clipboard`。证据：A-149 的小窗口，2026-12-01。出现 1 次。

## 打包与安装

- **electron-builder 的卸载项不写 `InstallLocation`。** 它只把目录写进 `HKCU\Software\<guid>`；要让卸载项自己带目录，在 `customInstall`（在它自己的注册表写入之后运行）里写 `WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" InstallLocation "$INSTDIR"`。卸载项的名字来自 `nsis.guid`（不设时由 `appId` 算出一个 UUID）。证据：[#96](https://github.com/chialecode/manga/issues/96)。出现 1 次。
- **会进公开证据的回执不能写本机路径。** `install-dev.json` 会复制进 `docs/evidence/`，公开内容检查把任何带盘符的路径当本机路径；目录写成 `%LOCALAPPDATA%\Programs\...` 这样的形式。证据：[#96](https://github.com/chialecode/manga/issues/96)。出现 1 次。
