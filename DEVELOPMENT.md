# qq 源码与检查

本仓库维护应用源码及应用私有测试。Chrona 主仓只提供通用 kernel、宿主、CLI、SDK 与合同；不再保存应用源码、应用共享业务包或固定应用副本。应用间组合测试放在拥有者的 `integration/`，使用同级 `chrona-module-*` checkout；通用 kernel/宿主测试依赖使用同级 `Chrona/` checkout。这些路径用于开发组合，不是自动安装或运行应用的入口。

`chat-conversations.ts` 及会话路由测试属于本应用私有源码，可按本应用需求修改；`applicationCall` 与 `readItems` 由宿主 `chrona` SDK 提供。

在 `settings.config.ts` 中声明网关开关、AppID、公开 URL 和角色提示。保存 `qq_bot.clientSecret` 后可启用网关。进程从首个事件取得生效设置，网关开关、AppID 和公开 URL 变更需重启实例，角色提示在下一轮生效。`settings` 负责读取和校验。`register` 只向已绑定的 Notify 登记渠道，失败交给内核重试。

绑定维护先停止应用。`bun bind-code.ts` 从标准输入接收 `{ dataDir, appId, workspaceId, ttlMinutes, replace }`，dataDir 指向 `gateway` 数据树。绑定码只保存摘要。

使用 `chrona package prepare` 和 `chrona package build` 生成独立包。运行包内的所有测试脚本，并在源码目录运行 `bun run typecheck` 和 `bun test`。回环测试默认从同级 `release/qq` 启动独立包，也可用 `QQ_TEST_PACKAGE` 指定本次构建目录的绝对路径。
