# 教训

开发中踩过、值得后来者避开的坑。每条：**规则** → 原因 → 证据（PR 号或日期）→ 出现次数。出现 3 次的提升进[开发规则](docs/dev-rules/development-workflow.md#lessons)或 [AGENTS](AGENTS.md)，并从这里删除。对其他项目也适用的教训，去那些仓库开 issue 分享。

## 本机环境

- **从 Agent 命令里启动常驻程序要先脱离作业对象。** Agent 的命令沙箱结束时会结束作业里的全部进程，托盘常驻的开发版会被一起关掉；`install-dev` 先请桌面外壳 `explorer.exe` 启动并核实父进程，记录 `viaShell` 与 `inJob`。证据：A-135，2026-11-22。出现 1 次。
- **在 Windows 上用脚本改文本文件要保留原换行符。** Python 的 `Path.write_text` 等默认按平台换行，会把整个文件的 LF 换成 CRLF，文档检查与源码匹配型测试随之失败。读写用字节或显式指定换行（`open(p, "w")` 同样会换）；仓库的 `.gitattributes` 会在提交时改回 LF，但工作区文件仍是 CRLF，核对提交内容要数字节而不是用 Git Bash 的 `grep $''`。证据：2026-11-24 另一个项目；2026-11-30 PR #169。出现 2 次。
- **中文 Windows 的默认代码页（cp936）会让文本模式子进程解码失败。** 调用 `git`、`gh` 取输出时显式指定 UTF-8。证据：2026-11-24 另一个项目。出现 1 次。

## 测试与 CI

- **验收用例与模块文档说法不一致时，以正本为准改实现，不要让用例把偏差锁死。** `docs/modules/video.md` 写着“帧号显示”也会请求建帧时间表，实现却只在逐帧时建，AT-80 的用例还断言“暂停不建”，结果暂停的画面一直显示“逐帧时计算帧号”，直到用户报告。改行为前先对照模块文档、验收表与 `gate.json` 的需求文字，三处一起改。证据：2026-11-30 A-145。出现 1 次。
- **测试里不要写死会过期的日期。** 固定的过期时间、证书有效期或“未来”日期到期后测试会突然失败；用相对当前时间计算。证据：2026-11-24 另一个项目的 CI。出现 1 次。
- **测试临时目录要随夹具清理。** 一次完整的测试曾在系统临时目录留下多个 `manga-*` 目录；夹具统一带清理，阶段入口在 Vitest 前后数目录，多出来算失败。证据：原 LOOP-25、LOOP-28。出现 2 次。
- **改测试名时同步 `scripts/stage/gate.json` 里引用它的必需用例。** 必需用例按测试全名的正则匹配，改名后匹配不到就是 `not-run`，`stage test` 与每周发布的 `check` 都会失败；改名后跑一次 `node scripts/stage.mjs test` 看有没有没被接受的用例。证据：#28 为 A-136 改名后连续两周没有发布，[#94](https://github.com/chialecode/manga/issues/94)。出现 1 次。
- **失败时故意保留的诊断目录不能再算成遗留目录。** 否则真正的失败原因被“临时目录没清理”盖住；失败输出先列失败的测试和没被接受的用例。证据：[#94](https://github.com/chialecode/manga/issues/94)。出现 1 次。

## 打包与安装

- **electron-builder 的卸载项不写 `InstallLocation`。** 它只把目录写进 `HKCU\Software\<guid>`；要让卸载项自己带目录，在 `customInstall`（在它自己的注册表写入之后运行）里写 `WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" InstallLocation "$INSTDIR"`。卸载项的名字来自 `nsis.guid`（不设时由 `appId` 算出一个 UUID）。证据：[#96](https://github.com/chialecode/manga/issues/96)。出现 1 次。
- **会进公开证据的回执不能写本机路径。** `install-dev.json` 会复制进 `docs/evidence/`，公开内容检查把任何带盘符的路径当本机路径；目录写成 `%LOCALAPPDATA%\Programs\...` 这样的形式。证据：[#96](https://github.com/chialecode/manga/issues/96)。出现 1 次。
