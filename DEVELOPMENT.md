# qq 源码与检查

本仓库维护应用源码及应用私有测试。Chrona 主仓只提供通用 kernel、宿主、CLI、SDK 与合同；不再保存应用源码、应用共享业务包或固定应用副本。应用间组合测试放在拥有者的 `integration/`，使用同级 `chrona-module-*` checkout；通用 kernel/宿主测试依赖使用同级 `Chrona/` checkout。这些路径用于开发组合，不是自动安装或运行应用的入口。

`chat-conversations.ts` 及会话路由测试属于本应用私有源码，可按本应用需求修改；`applicationCall` 与 `readItems` 由宿主 `chrona` SDK 提供。

平台 `enabled` 只控制 QQ 模块启停。`gatewayEnabled` 单独控制 QQ 网关，默认 `false`；启用模块、填写 AppID 或保存 `qq_bot.clientSecret` 都不会自动开启网关。要连接 QQ，先填写 AppID 并保存凭据，再显式开启网关。网关开关、AppID 和公开 URL 变更需重启实例，角色提示在下一轮生效。Web 通过 `settings` 读取表单、校验拟写入的配置，进程从首个事件取得生效设置。`register` 只向已绑定的 Notify 登记渠道，失败交给内核重试。

升级前手动转换 QQ 配置：保留模块顶层的 `enabled`，将旧 `settings.enabled` 改为业务字段 `gatewayEnabled`，不要从平台开关推断其值。例如 `{ enabled: true, settings: { enabled: false, appId: "12345" } }` 改为 `{ enabled: true, gatewayEnabled: false, appId: "12345" }`。旧网关开关缺省时可继续省略，只有确认要连接时才填 `gatewayEnabled: true`。

绑定维护先停止应用。`bun bind-code.ts` 从标准输入接收 `{ dataDir, appId, workspaceId, ttlMinutes, replace }`，dataDir 指向 `gateway` 数据树。绑定码只保存摘要。

使用 `chrona package prepare` 和 `chrona package build` 生成独立包。运行包内的所有测试脚本，并在源码目录运行 `bun run typecheck` 和 `bun test`。回环测试默认从同级 `release/qq` 启动独立包，也可用 `QQ_TEST_PACKAGE` 指定本次构建目录的绝对路径。
