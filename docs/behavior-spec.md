# QQ 预期表现表

> **规范依据**：本文件遵循 `Chrona/docs/specs/README.md` 中的预期表现表规范。
> 后续测试标题引用 `[QQ-NNN]`。`tested` 表示静态核查到明确的已有自动化断言，本次未执行测试，未作隔离验收。当前以 `index.ts` 使用的 Chat 路由为准；旧会话实现的测试不能直接证明现入口行为。

- **模块 / 子系统**：`qq`
- **仓库位置**：`chrona-module-qq`
- **ID 前缀**：`QQ`
- **最近核对**：`2026-12-05`（commit: `74d5ae2`，含工作区已有 `index.ts`、`module.json`、`integration/qq-chat.bun.test.ts` 未提交改动）

---

## 1. 职责范围与非目标

- **职责范围**：QQ 私聊网关与 owner 绑定、Chat 会话路由、消息与图片、通知投递与审批按钮、请求和跟进回执、网关通用设置与当前版本观察点清单。
- **明确非目标（Out of Scope）**：Chat 的 Run、上下文与会话执行本体，Notify 的通知策略、审批决议权限，Mind 的跟进策略，Web 设置页渲染。无独立可执行页面。

---

## 2. 核心功能预期表现表

| ID | 场景 / 前置条件 (Given) | 触发动作 (When) | 预期表现 (Then) | 异常 / 边界表现 | 验证层级与用例 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `QQ-001` | owner 查看或更改网关配置 | `settings` read/validate，进程首次收到事件时读取生效设置 | version 1 表单含 `gatewayEnabled`、AppID、AppSecret 配置状态、Public URL 和连接/绑定提示；网关默认关闭，与平台 `enabled` 独立；网关开关、AppID 和 Public URL 随实例重启生效，绑定和消息状态使用 `gateway` 数据树 | 旧业务字段 `enabled` 不能替代 `gatewayEnabled`；无凭据不可启用，错误 AppID、URL 或设置格式拒绝，密钥值不出现在表单 | `Integration` `test.ts`、`integration/qq-loopback.bun.test.ts`（`[QQ-001]`，验证声明默认值、表单、配置校验、启停与 Public URL 持久化、重启及凭据隐藏） | `tested` |
| `QQ-002` | 持有 QQ 绑定授权 | 创建、兑换绑定挑战 | 绑定仅属于对应 AppID 与 workspace，有效挑战一次成功；允许显式替换 | 过期、耗尽、错误工作区拒绝，绑定凭据的原值不持久公开 | `Unit` `configuration.bun.test.ts`（binding challenges are AppID-scoped, expire at the deadline and have a single winner）；`Integration` `integration/builtin-qq-bot.bun.test.ts`（binding code hash, permissions, attempt exhaustion, expiry and replacement，断言挑战文件不含原值、权限、失败及替换） | `tested` |
| `QQ-003` | 网关就绪 | 接收私聊 | 无绑定或非 owner 请求不触发 Chat，返回适当拒绝/帮助；活动 owner 文字原样发送至 Chat | 非法消息身份忽略，重复消息和重启不重复转送已接收事件 | `Unit` `official.bun.test.ts`（C2C wire messages without a valid id or author are ignored）；`Integration` `integration/builtin-qq-bot.bun.test.ts`（unbound and non-owner cannot reach concierge; stranger rate limit preserves help；owner text goes unchanged to chat.send; pushed replies answer their message; replay and restart dedupe，断言拒绝、调用数和原文） | `tested` |
| `QQ-004` | 网关需要接入平台 | 获取凭据和维持连接 | 缓存访问凭据直至提前刷新、并发共享获取，只接收私聊和获准的交互事件；断线恢复会话 | 凭据失败固定错误，日志不泄露值；心跳丢失重连；终止条件停止，停止后不建立新连接 | `Integration` `integration/builtin-qq-official.bun.test.ts`（token: cached until a minute before expiry, single-flight, string expires_in, secret and token never logged；token failure surfaces a fixed error without echoing the response；gateway: identify with C2C intent, dispatch DMs only, resume after reconnect, re-identify after invalid session, stop on fatal close；gateway: a missed heartbeat ACK forces a reconnect; stop() interrupts the backoff；gateway: stop() during the gateway lookup never opens a socket，断言凭据调用、日志、协议和关闭行为） | `tested` |
| `QQ-005` | 绑定 owner 含工作区 | 转发私聊至 Chat 并再次请求同一消息 | 原消息和 Chat 会话固定关联，重复与已提交丢回执仅恢复原请求，按 owner/workspace 隔离 | 解绑或替换不能看到旧请求或复用旧 route，未知请求返回 received false | `Unit` `chat-conversations.bun.test.ts`（the persisted Chat route belongs to both the QQ owner and workspace；concurrent polls reserve one reply and an exact late receipt wins after restart，断言三个独立会话、旧请求不可见、提交一次） | `tested` |
| `QQ-006` | 正在处理 owner 消息 | 等待及收到回复 | 慢回复 30 秒后发送等待提示，快回复直接发最终答复；回复关联原入站消息 | 被动窗口或额度耗尽、后台回复转 Notify outbox；每条被动消息最多 4 个序号，60 分钟到期 | `Integration` `integration/builtin-qq-bot.bun.test.ts`（only a slow answer gets a holding line (after 30 s), then the pushed reply with the next sequence；a quick answer gets no holding line; /new answers at once；passive quota reserves four unique sequences and expires after 60 min；expired passive window, unknown message (restart) or a background result go through the outbox；later replies to the same message (e.g. from a continuation run) take the next sequence, then the outbox after four，断言实际文字、顺序及 outbox） | `tested` |
| `QQ-007` | 已有 Chat 会话 | owner 请求新会话、回复引用消息 | 后续请求切换新会话，在途回复仍绑定原消息；引用仅关联当前会话的候选或属于绑定 owner 的通知上下文 | 跨会话引用拒绝，旧会话不可用提示重新发送 | `Integration` `integration/qq-chat.bun.test.ts`（QQ and Chat share their original conversation across restarts and handle %s，断言旧上下文提示 /new、跨会话引用拒绝、换绑新会话）；`integration/qq-loopback.bun.test.ts`（`[QQ-007]`，实际 QQ 网关验证 `/new`、跨会话引用拒绝、原消息收到晚到回复、已删除会话提示重新发送及重发创建新会话） | `tested` |
| `QQ-008` | owner 发送 QQ 图片或引用 | 网关解析、转 Chat | 保留文字、引用身份、附件顺序；支持附件独立消息，读取图片字节并检查大小与类型 | 不合法媒体或下载故障拒绝，最多 10 个附件，Chat 单张图片限制 2 MiB | `Unit` `official.bun.test.ts`（C2C wire messages preserve text, quote identity and attachment order，断言完整解析）；`Integration` `integration/builtin-qq-attachments.bun.test.ts`（download checks MIME, status, declared and streaming byte limits；images are identified by their bytes, whatever the CDN header says）；`integration/qq-loopback.bun.test.ts`（`[QQ-008]`，真实网关验证独立附件消息、文字与引用，以及 10 张有序图片、恰好 2 MiB 的原字节和三类下载/媒体失败不派发部分请求） | `tested` |
| `QQ-009` | 发送合法平台消息或长文本 | 平台发送、拆分内容 | 按 UTF-16 长度限制分段，保持字符顺序及完整 Unicode；返回 accepted/rejected/uncertain | 非法接收身份、格式或单段超限在读取凭据、网络发送前拒绝；平台拒绝、超时或无确认按实际证据分类 | `Unit` `official.bun.test.ts`（invalid outbound messages are rejected before reading credentials or sending；splitting Unicode text preserves order and UTF-16 bounds，断言零调用及拼接相等）；`Integration` `integration/builtin-qq-official.bun.test.ts`（send: passive reply carries msg_id; outcomes map to accepted / retryable / uncertain; 401 refreshes once，断言分类和刷新） | `tested` |
| `QQ-010` | Notify 发送普通渠道通知 | `deliver` | 仅向当前绑定 owner 主动投递，返回 outcome 和对应回执；本地限频明确拒绝 | 不允许的对象、陈旧 binding 不投递；启动、未配置、身份不合规返回明确拒绝；仅 Notify 允许调用 | `Integration` `integration/qq-loopback.bun.test.ts`（`[QQ-010]`，验证真实工具的 Notify 身份、启动/未配置拒绝、绑定和收件人边界、原平台回执）；`integration/builtin-qq-bot.bun.test.ts`（active delivery allowlist, local rate limit and no passive message id） | `tested` |
| `QQ-011` | Notify 含具体审批的通知，owner 交互 | 审批通知投递及 owner 决定 | 支持单次批准、拒绝按钮或对应文字，由 Notify 决议；按钮明确拒绝后可退回文字 | 非 owner 不能决定，永久授权不支持，审批命令不进入 Chat | `Integration` `integration/builtin-qq-bot.bun.test.ts`（approval decisions: buttons and owner text commands, never routed to chat；approval delivery carries buttons, and falls back to text when buttons are refused，断言决议数组、无 Chat 调用及文本回退） | `tested` |
| `QQ-012` | Chat 回复已经生成 | Chat 轮询发送 | 回复绑定 workspace、原消息，若已保留发送承诺，重启查询原证据 | 并发轮询仅一次发送，丢回复进入 outcome-unknown，不重放；匹配原回复的晚回执可更新为 platform-accepted | `Unit` `chat-conversations.bun.test.ts`（concurrent polls reserve one reply and an exact late receipt wins after restart，断言 pending、unknown、精确回复晚回执、发送次数均 1）；`integration/qq-loopback.bun.test.ts`（QQ resumes and replays against a loopback gateway with the same Chat request and reply，断言部分平台回复失败后 outcome-unknown、重放消息不增加平台发送） | `tested` |
| `QQ-013` | owner 或被允许的 Mind 查询 | `request-status` 指定请求或省略 | 返回 received、原入站时间及选择方式、Chat 执行、回复生成与平台交付证据；无记录 false | 当前绑定之外不可见，平台 accepted 不能证明用户看过；省略仅最新记录需用户核对 | `Integration` `integration/qq-loopback.bun.test.ts`（`[QQ-013]`，真实工具验证 owner/Mind、exact/latest、入站与执行证据、无记录和解绑）；`Unit` `chat-conversations.bun.test.ts`（the persisted Chat route belongs to both the QQ owner and workspace） | `tested` |
| `QQ-014` | Notify 按原会话发送 Mind 跟进 | `deliver`、owner 相关回复、`follow-up-status` | 授权当前绑定与会话，跟进通知以原 key 保留回执，仅可关联唯一有效问题的开始/暂停/取消；记录到 Chat，返回原 receipt、acceptedAt、reply 及覆盖范围 | 拒绝可终止或明确重试；平台已接收但 Chat 未确认返回 uncertain 并恢复记录，覆盖缺口不能推定无回复；换绑或会话变化限制读取 | `Integration` `integration/qq-chat.bun.test.ts`（QQ and Chat share their original conversation across restarts and handle %s，断言丢 Chat 记录后单次平台提交、三种决定、覆盖缺口及误用原会话拒绝）；`integration/qq-loopback.bun.test.ts`（`[QQ-014]`，真实入口验证 Notify 调用身份、原会话、平台已接受但 Chat 回执丢失、原 key 回执恢复及单次发送、成功覆盖、关联回复和切换后的覆盖缺口） | `tested` |
| `QQ-015` | Author 读取活动版观察点 | `observation-points` | 返回随该版本发布的 JSON 清单 | 其他 caller 拒绝；旧观察聚合测试不能证明当前入口清单读取 | `Integration` `integration/qq-loopback.bun.test.ts`（`[QQ-015]`，验证实际工具返回版本清单原文以及调用方限制） | `tested` |
| `QQ-016` | 通用设置中填写角色提示 | `settings` 校验后应用设置并执行 `before-agent-start` | 角色最多 3000 字符，缺省空；合法 QQ Channel 的 Chat 回合附加私聊上下文与角色提示，角色单独更新在下一轮生效，无需重建网关 | 非 kernel 或无法匹配 QQ/Chat 身份拒绝，非法角色不保存 | `Integration` `integration/qq-loopback.bun.test.ts`（`[QQ-016]`，默认值、3000 字符边界、有效回合上下文、身份拒绝、连接保留及重启生效） | `tested` |
| `QQ-017` | 聊天执行状态读取或外部回复传输异常 | 轮询后续请求与检查回执 | 保存错误原因和未知证据，不重复发送未知回复；暂不可读的请求不妨碍其他请求取得回复 | 平台真实收取由独立验收确认；当前 Chat 路由须保持队列推进，保存终态及原回执证据 | `Integration` `integration/qq-loopback.bun.test.ts`（`[QQ-017]`，真实网关保留部分平台投递的未知状态，Chat 队首状态读取失败时队尾仍回复，恢复后按原消息交付）；`Unit` `chat-conversations.bun.test.ts`（`[QQ-017]`，验证结构化失败原因、并发预留、重启后未知不重投及精确晚回执） | `tested` |
| `QQ-018` | 外部回复或通知结果未知 | 用户诊断 | 区分已接收、执行完成、回复生成、平台接收与用户阅读；运维可定位原请求失败及未确认范围 | 不猜测重放；安全遮蔽敏感细节；完整跨 Notify/QQ 原回执关联及日志验收待补 | `Integration` / `Manual` 待补整链路证据 | `planned` |

| `QQ-019` | 模块经内核批准请求私聊回复 | `reply` | 返回 delivered，支持显式 text 或 markdown，附文件链接或网页查看提示；关联原消息，否则进入 Notify outbox | 未绑定或工作区不匹配返回 unbound，格式非法拒绝，未知投递不触发猜测重放；直接工具权限和回执专项待补 | `Unit` `integration/qq-relay.bun.test.ts`（file links open the conversation on the web; without a public URL the reply says so，断言链接与提示）；`Integration` `integration/qq-loopback.bun.test.ts`（`[QQ-019]`，实际 SDK 工具 handler 验证工作区拒绝、格式校验、原消息 text 被动回复、附件提示、markdown 未知投递不进入 outbox、无原消息时按原格式和收件人提交 Notify）；Kernel `policy: ask` 的直接工具授权专项待补 | `implemented` |
| `QQ-020` | QQ 入站消息携带引用 | 发送 Chat 消息，或在当前 Run 调用 `quote` | 已证实的文本随用户输入传递；否则传不透明标志。仅当前 Run 的原请求、会话和绑定匹配时可按标志补查 | 已知跨会话引用被拒绝；未知标志、无 Run、身份不符或已结束返回不可用 | `Integration` [qq-loopback.bun.test.ts](../integration/qq-loopback.bun.test.ts)（`[QQ-020]`，真实 QQ handler 和 Chat 存储，合成平台与工具调用身份） | `tested` |
| `QQ-021` | QQ 启动或依赖变化 | 内核发送 `register` | 向已绑定的 Notify 挂载回调并登记当前绑定和就绪状态，重复登记保留网关连接。未绑定 Notify 时跳过 | 未配置凭据时正常登记为未就绪。启用后读取凭据异常、挂载或登记失败时，由内核重试。同一进程重试可恢复网关。运行中绑定变化主动上报，失败后随绑定刷新恢复 | `Integration` `test.ts`、`regression-test.ts`、`integration/qq-loopback.bun.test.ts`（`[QQ-021]`，未配置、读取失败后恢复、登记重试、连接复用及换绑上报） | `tested` |

---

## 3. 模块级不变量与状态转换

- **`QQ-090`**：实际绑定 owner 与 workspace 决定会话与回执归属，原消息对应固定 Chat 请求（`QQ-002`、`QQ-005`、`QQ-013`）。
- **`QQ-091`**：平台 accepted、rejected、uncertain 与 outbox 排队各有独立证据；未知回复不重放，精确的晚回执可收敛原回复（`QQ-009`、`QQ-012`、`QQ-014`）。
- **`QQ-092`**：具体审批能力来自 Notify 的当前授权；QQ 网关重连与 Chat 执行分属不同状态（`QQ-004`、`QQ-011`）。

- **关联全局不变量**：`INV-001`、`INV-002`、`INV-003`、`INV-004`、`INV-010`、`INV-022`。

---

## 4. UI 与交互预期

Web 通用设置及 QQ 私聊交互为集成验收对象。现有协议及工具测试不证明浏览器页面状态。

### 4.1 必需状态覆盖

| 状态 | 预期可见表现 | 主要操作 / 下一步 | 验证用例 |
| :--- | :--- | :--- | :--- |
| **空态 (Empty)** | 网关未启用或 owner 未绑定提示 | 填写配置、完成绑定 | `Browser` / `Manual` 待补 |
| **加载态 (Loading)** | 配置读取、连接或设置保存有进度反馈 | 等待、避免重复提交 | `Browser` / `Manual` 待补 |
| **错误态 (Error)** | 设置校验、缺凭据、网关失败或未知投递有明确提示 | 校正设置或查看原回执 | `Browser` / `Manual` 待补 |
| **等待态 (Waiting)** | 私聊慢回复提示；审批通知突出批准和拒绝；连接状态可辨认 | 等待、对具体审批决定 | `Browser` / `Manual` 待补 |
| **完成态 (Done)** | 网关就绪、绑定摘要、私聊答复及回执 | 继续对话或查看请求状态 | `Browser` / `Manual` 待补 |

### 4.2 布局与文案检查
- [ ] 设置英文优先，QQ 私聊文案按用户语言，避免不必要内部术语。
- [ ] Web 通用设置在 `1440×900`、`1024×768`、`390×844` 三视口主操作可见、控件对齐且手机无横向滚动（待浏览器验收）。

---

## 5. 变更记录（仅记录行为级变更）

| 日期 | 涉及 ID | 变更说明 |
| :--- | :--- | :--- |
| `2026-12-05` | `QQ-001`–`QQ-019`、`QQ-090`–`QQ-092` | 初版建立，静态核对含已有角色提示与 Chat hook 工作区改动，测试未运行。 |
