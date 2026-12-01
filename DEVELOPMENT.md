# qq 源码与检查

本仓库维护应用源码及应用私有测试。Chrona 主仓只提供通用 kernel、宿主、CLI、SDK 与合同；不再保存应用源码、应用共享业务包或固定应用副本。应用间组合测试放在拥有者的 `integration/`，使用同级 `chrona-module-*` checkout；通用 kernel/宿主测试依赖使用同级 `Chrona/` checkout。这些路径用于开发组合，不是自动安装或运行应用的入口。

`agent-conversations.ts`、`delivery.ts` 及会话/交付测试属于本应用私有源码，可按本应用需求修改；`applicationCall` 与 `readItems` 由宿主 `chrona` SDK 提供。

`configuration.ts` 是外部配置入口：`bun configuration.ts /absolute/qq-data-directory < configuration.json`。输入包含数字字符串 `appId`、绝对 `secretFile`，可选 `publicUrl`；它仅写应用私有 `qq-host.json`。运行时直接读取本应用配置并保留 secretFile 的私有普通文件/属主/非空校验及 token 刷新时读取，不依赖主仓 QQ 环境接线或 QQ 专属凭据适配器。

`bind-code.ts` 保留应用自有绑定维护入口：向 stdin 传入 `{ dataDir, appId, workspaceId, ttlMinutes, replace }`；dataDir 是 QQ 自身数据目录。复用 `createQqBotState().createChallenge()`，仅保存绑定码 hash，不访问 Chrona 数据库。配置或绑定维护前停止所属应用进程。

本轮仅迁移/编辑源码并做文件、导入、JSON 与 diff 静态检查；没有构建、编译、测试、lint、typecheck、安装、模型/服务调用、提交或推送。`vendor/`、既有运行/浏览器制品、`bun.lock`、`chrona-material.json`、材料 hash/pin 未因本轮源码修改而重算，旧制品不能证明这些修改已生效。后续发行须在授权构建后生成真实制品、锁与材料记录。
