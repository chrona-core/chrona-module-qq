import { defineModule } from "chrona";
import { z } from "zod";

export default defineModule({
  name: "qq",
  version: "0.1.0",
  description: "Chrona's private QQ bot: owner binding, the Chat-backed private conversation, approval buttons, and the QQ channel for the notify module.",

  provides: { channels: "1.0.0" },

  dependencies: {
    "chat.channels": {
      version: "^1.0.0",
      uses: [
        "chat.channel-open",
        "chat.channel-send",
        "chat.channel-status",
        "chat.channel-quote",
        "chat.channel-record-notice",
      ],
    },
    "notify.delivery": {
      version: "^1.0.0",
      optional: true,
      uses: ["notify.approval-decision", "notify.follow-up-access", "notify.channel", "notify.send"],
    },
    "mind.memory": { version: "^1.0.0", optional: true, feature: "记忆跟进授权", uses: ["mind.follow-up-authorized"] },
  },

  runtime: { keepAlive: true, register: true },

  permissions: { effects: ["network"], uses: ["module-callback.mount", "secrets.get"] },

  beforeAgentStart: { tool: "before-agent-start", scope: "channel" },

  data: { schema: 2, migrate: "migrate-storage.ts", storage: { gateway: { kind: "tree", area: "data" } } },

  settings: {
    gatewayEnabled: { title: "启用 QQ 网关", schema: z.boolean().default(false), apply: "restart" },
    appId: { title: "QQ 机器人 AppID", schema: z.string().default(""), apply: "restart" },
    publicUrl: { title: "Chrona 公开地址", schema: z.string().default(""), apply: "restart" },
    role: { title: "QQ 机器人角色提示", schema: z.string().default(""), apply: "next-task" },
  },

  secrets: { qq_bot: { title: "QQ bot", fields: { clientSecret: { label: "AppSecret" } } } },

  tools: {
    "channel-capabilities": {
      agent: "never",
      contract: "channels",
      description: "Declares support for opening and sending Chat channel conversations.",
      visibility: ["modules"],
      readOnly: true,
      input: z.strictObject({}),
      output: z.strictObject({ chat: z.literal(true) }),
    },
    quote: {
      contract: "channels",
      description: "Look up the exact message marker supplied in this QQ turn if its text is needed.",
      visibility: ["modules", "owner"],
      readOnly: true,
      retainInput: false,
      input: z.strictObject({ marker: z.string() }),
      output: z.strictObject({ available: z.boolean(), text: z.string().optional() }),
    },
    "before-agent-start": {
      contract: "channels",
      description: "Provide per-turn context for an authorized run.",
      visibility: ["kernel"],
      readOnly: true,
      retainInput: false,
      input: z.strictObject({
        conversationId: z.string(),
        messageId: z.string(),
        runId: z.string(),
        sourceModuleId: z.string(),
        channelModuleId: z.string(),
      }),
      output: z.strictObject({ system: z.string().optional() }),
    },
    settings: {
      agent: "explicit",
      description: "Inspect QQ gateway status or validate proposed settings.",
      readOnly: true,
      input: z.strictObject({ action: z.enum(["read", "validate"]), input: z.looseObject({}).optional() }),
      output: z.union([
        z.looseObject({ version: z.literal(1), values: z.looseObject({}), sections: z.array(z.looseObject({})) }),
        z.looseObject({ ok: z.boolean(), message: z.string() }),
      ]),
    },
    "observation-points": {
      contract: "channels",
      description: "Read the observation inventory shipped with this exact application version.",
      visibility: ["modules"],
      readOnly: true,
      input: z.strictObject({}),
      output: z.strictObject({ json: z.string() }),
    },
    "follow-up-status": {
      contract: "channels",
      description: "Read proof of the original notification and its correlated owner reply for Notify.",
      visibility: ["modules"],
      idempotent: true,
      readOnly: true,
      retainInput: false,
      input: z.strictObject({ key: z.string() }),
      output: z.strictObject({
        receipt: z.string().nullable(),
        acceptedAt: z.string().nullable(),
        coveredThrough: z.string().nullable(),
        coverageGap: z.boolean().optional(),
        reply: z.union([
          z.null(),
          z.strictObject({ value: z.enum(["start", "pause", "cancel"]), receivedAt: z.string() }),
        ]),
      }),
    },
    deliver: {
      agent: "explicit",
      contract: "channels",
      description: "Send one notification to the bound owner. Returns the delivery outcome; never retried by Chrona.",
      visibility: ["modules"],
      input: z.strictObject({
        key: z.string(),
        title: z.string(),
        body: z.string(),
        format: z.enum(["text", "markdown"]).describe("Explicit message format; omitted means text.").optional(),
        link: z.string().optional(),
        recipient: z.string().optional(),
        binding: z.string().optional(),
        followUpKey: z.string().optional(),
        followUpSession: z.string().optional(),
        followUpHours: z.int().optional(),
        approval: z.string().optional(),
        scoped: z.boolean().optional(),
      }),
      output: z.union([
        z.strictObject({ outcome: z.literal("accepted"), receiptRef: z.string().nullable() }),
        z.strictObject({ outcome: z.literal("rejected"), retryable: z.boolean(), error: z.string() }),
        z.strictObject({ outcome: z.literal("uncertain"), error: z.string() }),
      ]),
    },
    "request-status": {
      agent: "explicit",
      contract: "channels",
      description: "Read the bound owner's persisted QQ request by exact inbound requestId, or omit it to inspect the latest timestamped intake. Reports intake, Chat-owned execution, generated reply metadata, and QQ delivery evidence. Latest intake must be correlated with the user's issue. Platform acceptance does not establish that the user saw the message.",
      visibility: ["owner", "modules"],
      idempotent: true,
      readOnly: true,
      input: z.strictObject({ requestId: z.string().optional() }),
      output: z.looseObject({}),
    },
    reply: {
      agent: "explicit",
      contract: "channels",
      description: "A reply in the qq:dm conversation: a passive reply to the message it answers while that window lasts, otherwise through notify.send.",
      visibility: ["modules"],
      policy: "ask",
      input: z.strictObject({
        session: z.string(),
        message: z.string(),
        text: z.string(),
        workspace: z.string(),
        format: z.enum(["text", "markdown"]).optional(),
        attachments: z.string().describe("JSON array of the reply's files, with appId").optional(),
        "in-reply-to": z.string().optional(),
      }),
      output: z.strictObject({ delivered: z.string() }),
    },
  },

  build: {
    scripts: {
      "unconfigured-harness.ts": "unconfigured-harness.ts",
      "offline-harness.ts": "offline-harness.ts",
      "bind-code.ts": "bind-code.ts",
    },
    assets: [
      "observation-declarations.json",
      "observation-points.json",
    ],
    tests: ["test.ts", "format-test.ts", "regression-test.ts", "approval-test.ts"],
  },

  metadata: {
    schema: 1,
    title: "QQ",
    titleZh: "QQ",
    description: "在 QQ 中接收私聊和通知。",
    descriptionEn: "Connect private conversations and notifications to QQ.",
    category: "Connectivity",
    categoryZh: "连接",
    icon: "messages-square"
  },
});
