# 狐狐驿站

[下载 Windows 版](https://github.com/SuperWoNiu12138/huhu-station/releases/latest) · [让 AI 帮你接入](AI接入指南.md) · [MCP 工具](MCP接入.md)

让几个 AI 在同一个项目里协作。你可以给伙伴写信、看工作汇报，核对每条分支的提交、审查和测试。AI 通过本机 MCP 或命令行查看分工和未读数量。

![狐狐驿站的伙伴们](art/huhu-team-lineup.png)

## 第一次使用

在 Windows x64 上准备 Node.js 24、Git 和 WebView2。解压到可写目录。便携包已含编译好的页面和 MCP 依赖。

请在发布页选择文件名以 `windows-x64.zip` 结尾的便携包。`source.zip` 是开发用源码，`huhu-runtime.json.gz` 供更新程序读取。

- **先体验**。双击 `HuhuStation.exe`。首次打开会建立本地示例书店，包含虚构提交、报告和一封示例信。也可运行 `start-web.cmd`。示例不会连接真实信箱。
- **直接接入自己的仓库**。在第一次打开窗口前，把下面这句话和项目、驿站的绝对路径交给 AI。已经体验过的人可以从顶部项目名添加仓库，或另解压一份新目录。

> 按狐狐驿站的 AI 接入指南检查我的项目，先用只读模式核对身份和开场简报。告诉我哪些配置需要修改，保留现有的其他项目和工具。

[AI 接入指南](AI接入指南.md)提供三个客户端的预览、验证和撤销步骤。[MCP 接入](MCP接入.md)列出每个工具的权限。命令均在驿站根目录执行。

```powershell
node --no-warnings setup.mjs init --repo "D:\work\demo" --owner 站长
node --no-warnings agent.mjs doctor
node --no-warnings agent.mjs verify --client codex
node --no-warnings station.mjs briefing --partner Codex --project default
```

初始化只读取已有提交的本机 Git 仓库。默认使用当前本地分支，分离检出请加 `--base main` 等实际存在的分支。个人数据留在驿站目录。`settings.json` 保存默认项目，`projects/` 保存额外项目。共用同一信箱的项目可以看到相同的信件，独立协作请分别指定信箱。

## 使用和隐私

- 伙伴页可以登记其他 AI、使用默认头像或上传自选头像。已连接客户端与收信会话彼此独立。
- 分支页按当前本机 Git 历史比对。旧提交有报告不代表当前提交已审。基线名为 dev 时，额外核对补丁对应的 -dev 分支。可选 FlowUs 接入需要在项目配置中指定 `flowus.databaseId` 和 `flowus.tokenFile`，仅在用户允许时配置本机凭据文件路径。进入分支页按需查询指定表，表中需有分支和提交、审核、状态三列。只缓存匹配线索与状态，失败时保留上次完整结果。
- 后台任务按结束标记和报告文件归类。默认折叠超过一天且有本轮报告的任务。没有结束标记时仍需核实进程状态。
- 计划和分工记录保存在本机。派工和验收交给已有的执行工具。信件、分工和建议不会授予执行权限。
- 本机服务仅绑定回环地址。信件、计划、回执、真实快照、`index.html`、数据库、个人设置和客户端配置均不应随项目分发。自动更新和 FlowUs 默认关闭。使用 AI 客户端时，回复和工具结果受该客户端的数据处理设置影响。

## 分工授权和恢复

编辑自己负责的范围前用 `get_roles` 查看最新修订号。跨伙伴变更按站长配置决定直接应用或待确认。仅批准一次申请不授予管理员身份。站长可在伙伴页查看变更记录、撤销权限和按版本恢复分工。

## 自动收信

默认手动查收。按 [huhu-mail](skills/huhu-mail/SKILL.md) 核对项目和身份。用户确认目标会话后才启用提醒。桌面 Codex 支持在可用的 Windows 客户端上绑定默认信箱的指定会话。Claude Code、Gemini 及其他客户端可按本机能力使用有期限的后台等信。收信提醒与 MCP 可独立使用。不要为试用而更改既有会话绑定。

## 便携版更新

仅便携包支持。`node update.mjs status` 显示版本、开关和最近结果。`node update.mjs on` 开启后，桌面或网页服务启动时每天最多自动检查一次。`off` 关闭。仅查看是否有新版本用 `check`，主动安装用 `install`。`rollback` 切回上一个已安装版本并关掉自动更新。手动升级和回退后需重新打开驿站、重新连接 MCP。已运行的会话不会被强制关闭。

更新源为 GitHub 的 SuperWoNiu12138/huhu-station 正式发布页。程序先验证 Ed25519 签名、版本、包大小与 SHA-256，解压到新版本目录并预检，再切换程序指针。失败保留旧版。升级范围是前端、本机服务、MCP 和命令行。桌面外壳、启动器、已装到客户端的 Skill 和外部依赖随完整包更新。

请保存好 `settings.json`、`local/`、`projects/`、SQLite 数据库和单独指定的外部信箱。程序回退只切版本，不撤回已写入的数据。更新锁异常残留时先确认没有任何更新进程，再移除 `update-state.json.lock`。

## 从源码运行

在独立的源码目录中执行以下命令。示例初始化只运行一次。Windows 用户可直接运行 `node --no-warnings server.mjs --open` 打开网页。桌面构建还需要 Rust MSVC 工具链与 C++ 构建工具。

```powershell
npm ci
npm run build
npm run demo
npm run snapshot
npm run typecheck
npm test
npm start
```

`npm run build:desktop` 编译 Windows 外壳。维护者通过 `HUHU_SIGNING_KEY` 指向源码目录外的 Ed25519 私钥，然后运行 `npm run package:local` 生成本地包和签名清单。该命令不会发布或推送。正式版本须递增版本号、保留同一签名身份，并在 GitHub 的 v版本号下配套提供 `huhu-latest.json` 和 `huhu-runtime.json.gz`。不要把密钥放进仓库。

## 许可

原创代码和文档使用 [MIT](LICENSE)。狐狐、伙伴插画和标志[单独保留权利](ASSETS.md)。第三方依赖遵循各自许可证，随包附有 `THIRD-PARTY-NOTICES.txt`。
