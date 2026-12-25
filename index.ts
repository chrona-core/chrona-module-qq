import { applicationCall, chrona, ModelError, on, onDisconnect } from "chrona";
import { createHash } from "node:crypto";
import { storage } from "chrona/storage";
import { createChronaQqDelivery, createQqBotHandler, createQqBotState, parseApprovalDecision, DEDICATED_CHANNEL, DEDICATED_PLATFORM, QqPassiveRejection, type DeliveryMessage, type DeliveryOutcome, type QqBinding, type QqReplyItem } from "./bot";
import { ackQqInteraction, createQqGateway, createQqTokenSource, downloadQqAttachment, sendQqC2c, uploadQqImage, validateQqFormat, type QqLog } from "./official";
import { approvalBinding, createRelay } from "./relay";
import { createChatConversations } from './chat-conversations';
import observationPoints from './observation-points.json';

let intakeGapAt: string | undefined;
const log: QqLog = (event, fields = {}) => {
  if (['qq.chat_failed', 'qq.handler_failed', 'qq.inbound_failed'].includes(event)) intakeGapAt = new Date().toISOString();
  console.error(JSON.stringify({ component: 'qq-bot', event, ...fields }));
};
type Args = Record<string, string | boolean | number | undefined>;
// Registered before any await: calls can arrive while the module is still starting.
let inbound = Promise.resolve();
let unavailableDelivery: DeliveryOutcome = { outcome: "rejected", retryable: true, error: "QQ bot is starting" };
// The SDK supplies effective settings on events, including after a same-version process restart.
let startup: Promise<void> | undefined;
function startOnce(params: unknown) {
  if (!startup) {
    startup = startRuntime(params).then(() => wakePoll());
    void startup.catch(error => {
      startup = undefined;
      log("qq.start_failed", { error: String(error) });
    });
  }
  return startup;
}
async function reply(item: QqReplyItem) {
  return runtime ? runtime.reply(item) : "unconfigured";
}
on("tool", async event => {
  const ready = startOnce(event.params);
  const args = event.args as Args;
  if (event.id === "before-agent-start") {
    if (event.caller?.kind !== "kernel" || args.channelModuleId !== chrona.self.moduleId || args.sourceModuleId !== chrona.dependencies.chat) {
      throw new ModelError("forbidden", "QQ hook requires a verified QQ conversation");
    }
    return { result: { system: ["This is a private QQ bot conversation. Your reply is delivered to the bound QQ owner.", event.params.role].filter(Boolean).join("\n\n") } };
  }
  if (event.id === 'channel-capabilities') return { result: { chat: true } };
  if (event.id === 'quote') {
    const caller = event.caller, runId = event.call?.executionRunId, marker = String(args.marker ?? '');
    if (caller?.kind !== 'module' || caller.moduleId !== chrona.dependencies.chat || !runId || !/^[0-9a-f]{64}$/.test(marker)) {
      return { result: { available: false } };
    }
    await ready;
    try {
      const scope = await applicationCall<{ conversationId: string; requestId: string } | null>('chat.channel-quote', { runId, quoteRef: marker });
      return { result: scope ? await conversations.quote(marker, scope.requestId, scope.conversationId) : { available: false } };
    } catch (error) {
      log('qq.quote_unavailable', { code: error instanceof ModelError ? error.code : 'failed' });
      return { result: { available: false } };
    }
  }
  if (event.id === "settings") {
    // The kernel admits owner calls and modules whose uses match qq.settings.
    if (event.caller?.kind !== "owner" && event.caller?.kind !== "module") throw new ModelError("forbidden", "Owner settings required");
    await ready;
    return { result: await settings(event.args, parseSettings(event.params)) };
  }
  if (event.id === 'observation-points') {
    if (event.caller?.kind !== 'module' || event.caller.module !== 'author') throw new ModelError('forbidden', 'Author is required');
    return { result: { json: JSON.stringify(observationPoints) } };
  }
  if (event.id === "request-status") {
    if (event.caller?.kind !== "owner" && !(event.caller?.kind === "module" && event.caller.module === "mind")) throw new ModelError("forbidden", "QQ request status requires the owner or Mind");
    await ready;
    const result = await conversations.requestStatus(args.requestId === undefined ? undefined : String(args.requestId));
    return { result };
  }
  if (event.id === 'follow-up-status') {
    if (event.caller?.kind !== 'module' || event.caller.moduleId !== chrona.dependencies.notify) throw new ModelError('forbidden', 'Follow-up status requires Notify');
    const coverage = runtime?.intakeCoverage() ?? null;
    await inbound;
    const current = runtime?.intakeCoverage();
    return { result: await conversations.followUpStatus(String(args.key), current?.from === coverage?.from ? coverage : null, intakeGapAt) };
  }
  if (event.id === "deliver") {
    if (event.caller?.kind !== "module" || event.caller.moduleId !== chrona.dependencies.notify) throw new ModelError("forbidden", "QQ outbox delivery requires Notify");
    const invalid = validateQqFormat(args.format);
    if (invalid) return { result: invalid };
    if (!runtime) return { result: unavailableDelivery };
    const result = await runtime.deliver({
      idempotencyKey: String(args.key),
      format: args.format as DeliveryMessage["format"],
      title: String(args.title),
      body: String(args.body),
      link: typeof args.link === "string" ? args.link : null,
      recipient: typeof args.recipient === "string" ? args.recipient : null,
      ...(typeof args.binding === "string" ? { binding: args.binding } : {}),
      ...(typeof args.followUpSession === "string" ? {
        followUpKey: typeof args.followUpKey === "string" ? args.followUpKey : undefined,
        followUpSession: args.followUpSession,
        followUpHours: Number(args.followUpHours),
      } : {}),
      ...(typeof args.approval === "string" ? { approval: { id: args.approval, scoped: args.scoped === true } } : {}),
    });
    return { result };
  }
  if (event.id === "reply") {
    const invalid = validateQqFormat(args.format);
    if (invalid) throw new ModelError("invalid", invalid.error);
    await ready;
    let attachments: QqReplyItem["attachments"] = [];
    try { attachments = JSON.parse(String(args.attachments ?? "[]")); } catch { log("qq.reply_attachments_invalid"); }
    return { result: { delivered: await reply({ messageId: String(args.message), sessionId: typeof args.session === "string" ? args.session : null, text: String(args.text), workspace: String(args.workspace),
      inReplyTo: typeof args["in-reply-to"] === "string" ? args["in-reply-to"] : null, attachments, format: args.format as QqReplyItem["format"] }) } };
  }
  throw new Error(`Unknown tool ${event.id}`);
});
on("register", ({ params }) => startOnce(params).then(registerChannel));

// Lifecycle failures belong to the kernel. Only later binding changes need local recovery.
let channel: { binding?: string; retry: boolean } | undefined;
async function registerChannel() {
  const owner = await runtime?.binding();
  channel = { binding: owner ? approvalBinding(owner) : undefined, retry: false };
  await reportReady(channel.binding);
}
async function reportReady(binding?: string) {
  const recipientId = chrona.dependencies.notify;
  if (!recipientId) return;
  // Notify uses this timestamp to ignore reports that arrive late.
  const at = new Date().toISOString();
  const mount = (tool: string) => applicationCall<{ callbackId: string }>('module-callback.mount', { recipientId, tool });
  const [delivery, status] = await Promise.all([mount('deliver'), mount('follow-up-status')]);
  const ready = Boolean(binding);
  const reply = await chrona.call<{ ready: boolean } | { ignored: boolean } | { error: string; message: string }>({ moduleId: recipientId, tool: "channel" }, {
    callbackId: delivery.callbackId,
    statusCallbackId: status.callbackId,
    channel: DEDICATED_CHANNEL,
    tool: "deliver",
    ready,
    at,
    approvalCapable: true,
    followUpCapable: true,
    ...(binding ? { binding, requestAccess: true } : {}),
  });
  if ("error" in reply) throw new ModelError(reply.error, reply.message);
  if (!("ready" in reply) || reply.ready !== ready) throw new Error("Notify did not confirm QQ channel registration");
}
const dataDir = storage.resource("gateway", "tree");
const conversations = createChatConversations({ dataDir, call: applicationCall, binding: async () => runtime ? runtime.binding() : null, deliver: reply,
  authorizeFollowUpReply: async (key, pursuitId, session) => followUpAllowed(key, `mind-follow-up:${pursuitId}`, session, true) });
async function followUpAllowed(deliveryKey: string, key: string, session: string, reply: boolean) {
  const mind = await applicationCall<{ allowed?: boolean }>('mind.follow-up-authorized', { key, session, reply });
  if (mind.allowed !== true) return false;
  const notify = await applicationCall<{ allowed?: boolean }>('notify.follow-up-access', { key: deliveryKey });
  return notify.allowed === true;
}
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let polling = false, wakePending = false, disconnected = false;
function wakePoll(delay = 0) {
  if (disconnected) return;
  if (polling) { wakePending = true; return; }
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    polling = true;
    let active = false;
    try { active = await conversations.poll(); }
    catch (error) { log('qq.conversation_poll_failed', { error: String(error) }); active = true; }
    finally {
      polling = false;
      if (active || wakePending) { wakePending = false; wakePoll(1000); }
    }
  }, delay);
}
onDisconnect(() => { disconnected = true; clearTimeout(pollTimer); void runtime?.stop(); });
type QqSettings = { gatewayEnabled: boolean; appId: string; publicUrl: string; role?: string };
let currentSecret: string | undefined;
let runtime: {
  stop(): Promise<void>;
  status: ReturnType<typeof createQqGateway>["status"];
  binding(): Promise<QqBinding | null>;
  intakeCoverage(): { from: string; through: string } | null;
  deliver(message: DeliveryMessage): Promise<DeliveryOutcome>;
  reply(item: QqReplyItem): Promise<string>;
} | undefined;

function ownerHash(binding: QqBinding) {
  return createHash("sha256").update(`${DEDICATED_PLATFORM}:${binding.openid}`).digest("hex").slice(0, 12);
}

async function readKernelSecret() {
  try { return (await chrona.secret({ name: "qq_bot" })).value.clientSecret || undefined; }
  catch (error) {
    if (error instanceof ModelError && error.reason === "unconfigured") return undefined;
    throw error;
  }
}
function parseSettings(raw: unknown): QqSettings {
  const values = raw as Partial<QqSettings> | undefined;
  if (!values || typeof values.gatewayEnabled !== "boolean" || typeof values.appId !== "string" || typeof values.publicUrl !== "string") throw new ModelError("invalid", "Invalid QQ settings");
  const appId = values.appId.trim(), publicUrl = values.publicUrl.trim();
  if ((values.gatewayEnabled || appId) && !/^\d{5,20}$/.test(appId)) throw new ModelError("invalid", "QQ AppID must contain 5–20 digits");
  const parsed = URL.parse(publicUrl);
  if (publicUrl && (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash)) throw new ModelError("invalid", "Invalid public URL");
  if (values.role !== undefined && (typeof values.role !== "string" || values.role.length > 3000)) throw new ModelError("invalid", "QQ role prompt must be at most 3000 characters");
  return { gatewayEnabled: values.gatewayEnabled, appId, publicUrl, role: values.role ?? "" };
}
async function settings(args: Record<string, unknown>, values: QqSettings) {
  if (args.action === "validate") {
    const input = args.input as Record<string, unknown> | undefined;
    if (input?.action !== "write") throw new ModelError("invalid", "Invalid QQ settings action");
    const candidate = parseSettings(input.values);
    if (candidate.gatewayEnabled && !await readKernelSecret()) throw new ModelError("invalid", "Save the QQ AppSecret before enabling the gateway");
    return { ok: true, message: "" };
  }
  if (args.action !== "read") throw new ModelError("invalid", "Invalid QQ settings action");
  const secret = await readKernelSecret();
  const binding = await runtime?.binding();
  const status = runtime?.status();
  const owner = binding && ownerHash(binding);
  return {
    version: 1, values, managedCredentials: ["qq_bot"],
    banners: [{ tone: status?.state === "ready" ? "success" : "info", text: status ? `QQ gateway: ${status.state}${status.lastCloseCode ? ` (${status.lastCloseCode})` : ""}` : "QQ gateway is not running." },
      { tone: "info", text: binding ? `Owner ${owner} bound on ${binding.boundAt}.` : "Owner is not bound. Generate a binding code with the QQ binding command and send it to the bot." },
      ...(values.gatewayEnabled && secret !== currentSecret ? [{ tone: "warning", text: "Restart the gateway to apply the changed QQ credential." }] : [])],
    sections: [{ id: "qq-connection", title: "QQ bot connection", validate: true, fields: [
      { key: "gatewayEnabled", kind: "boolean", label: "Enable QQ gateway" },
      { key: "appId", kind: "string", label: "AppID", monospace: true },
      { key: "clientSecret", kind: "secret", label: "AppSecret", secretName: "qq_bot", secretField: "clientSecret", configured: Boolean(secret) },
      { key: "publicUrl", kind: "string", label: "Public URL" },
      { key: "role", kind: "string", label: "QQ bot role prompt" },
    ] }],
  };
}

async function startRuntime(params: unknown) {
  const configuration = parseSettings(params);
  const secret = configuration.gatewayEnabled ? await readKernelSecret() : undefined;
  currentSecret = secret;
  if (!secret) {
    unavailableDelivery = { outcome: "rejected", retryable: false, error: "QQ bot is not configured" };
    return;
  }
  const appId = configuration.appId;
  const tokens = createQqTokenSource({ appId, readSecret: async () => secret, log });
  const state = createQqBotState(dataDir, appId);
  const relay = createRelay({ conversations: { ...conversations, async send(input) {
    try { return await conversations.send(input); } finally { wakePoll(); }
  } }, call: (target, args) => applicationCall(target, args), notify: args => chrona.call({ moduleId: chrona.dependencies["notify"]!, tool: "send" }, args, { mode: "async", key: `final:${String(args.key)}` }),
    publicUrl: configuration.publicUrl, download: downloadQqAttachment });
  let recipients = new Set<string>();
  const delivery = createChronaQqDelivery({ tokens, publicUrl: configuration.publicUrl, allowedRecipients: () => recipients });
  async function refreshBinding(bound?: QqBinding) {
    const binding = bound ?? await state.binding();
    recipients = new Set(binding ? [`${DEDICATED_PLATFORM}:${binding.openid}`] : []);
    const identity = binding ? approvalBinding(binding) : undefined;
    if (!disconnected && channel && (channel.binding !== identity || channel.retry)) {
      const update = { binding: identity, retry: false };
      channel = update;
      try { await reportReady(identity); }
      catch (error) {
        update.retry = true;
        log("qq.channel_report_failed", { error: String(error) });
      }
    }
    return binding;
  }
  const handler = createQqBotHandler({ state, log, resolveApproval: relay.resolveApproval, chat: { send: relay.send },
    reply: async (openid, messageId, text, msgSeq, item, format) => {
      const image = item ? await relay.replyImage(item).catch(() => null) : null;
      // Unsupported media stays available through the authenticated web link.
      const mediaFileInfo = image ? await uploadQqImage({ tokens, openid, bytes: image }) ?? undefined : undefined;
      const result = await sendQqC2c({ tokens, openid, content: text, replyTo: messageId, msgSeq, format, ...(mediaFileInfo ? { mediaFileInfo } : {}) });
      if (result.outcome === "rejected") throw new QqPassiveRejection("QQ rejected the passive reply");
      if (result.outcome !== "accepted") throw new Error("Passive reply outcome is unknown");
      if (item) await relay.setExternalId(item.messageId, `qq:out:${result.messageId}`).catch(() => log("qq.receipt_store_failed"));
    },
    // A replacement owner must not receive an old final reply: pin it to its sender.
    enqueueFinal: (binding: QqBinding, key, text, sessionId, format) => relay.enqueueFinal(key, text, `${DEDICATED_PLATFORM}:${binding.openid}`, sessionId, format).then(() => {}),
    onBound: async binding => { await refreshBinding(binding); },
  });
  const gateway = createQqGateway({ appId, tokens, log,
    onMessage: message => {
      const receivedAt = new Date().toISOString();
      inbound = inbound.then(() => handler.onMessage({ ...message, receivedAt })).catch(error => {
        log('qq.inbound_failed', { error: String(error) });
      });
    },
    onInteraction: interaction => { inbound = inbound.then(async () => {
      // A button click is the owner's decision only when the bound owner clicked it.
      await ackQqInteraction({ tokens, id: interaction.id }).catch(() => log("qq.interaction_ack_failed"));
      const binding = await refreshBinding(), decision = parseApprovalDecision({ button: interaction.data });
      log("qq.approval_click", { result: decision && binding?.openid === interaction.openid ? await relay.resolveApproval(binding, decision).catch(() => "failed") : "ignored" });
    }).catch(() => log("qq.interaction_failed")); },
  });
  function intakeCoverage() {
    const { state, readyAt } = gateway.status();
    if (state !== 'ready' || !readyAt || intakeGapAt && intakeGapAt >= readyAt) return null;
    return { from: readyAt, through: new Date(Date.now() - 1).toISOString() };
  }
  async function deliver(message: DeliveryMessage): Promise<DeliveryOutcome> {
    const binding = await refreshBinding();
    if (message.binding && (!binding || approvalBinding(binding) !== message.binding)) {
      return { outcome: 'rejected', retryable: false, error: 'QQ account binding changed before delivery' };
    }
    if (message.followUpSession) {
      if (!binding || !message.binding) return { outcome: 'rejected', retryable: false, error: 'Original QQ binding is unavailable' };
      const session = message.followUpSession, key = message.followUpKey;
      const text = [message.title, message.body].filter(Boolean).join('\n\n');
      return conversations.deliverFollowUp({ key: message.idempotencyKey, session, text, owner: binding, waitHours: message.followUpHours ?? 24, pursuitId: key?.slice('mind-follow-up:'.length) },
        () => delivery.send({ ...message, recipient: `${DEDICATED_PLATFORM}:${binding.openid}` }),
        () => key ? followUpAllowed(message.idempotencyKey, key, session, false) : Promise.resolve(false));
    }
    const result = await delivery.send(message);
    const final = /(?:^|:)response:qq-final:(.+):(reply:[a-f0-9-]+)$/.exec(message.idempotencyKey);
    if (final) {
      await conversations.recordDeliveryOutcome(final[1]!, final[2]!, result.outcome, result.outcome === "rejected" && result.retryable).catch(() => log("qq.delivery_outcome_store_failed"));
    }
    if (binding && message.recipient === `${DEDICATED_PLATFORM}:${binding.openid}` && result.outcome === "accepted" && result.receiptRef) {
      const externalId = `qq:out:${result.receiptRef.slice(`${DEDICATED_PLATFORM}:`.length)}`;
      await (final ? relay.setExternalId(final[2]!, externalId) : relay.recordDelivered([message.title, message.body].filter(Boolean).join("\n\n"), externalId, binding)).catch(() => log("qq.receipt_store_failed"));
    }
    return result;
  }
  gateway.start();
  let refreshing: Promise<unknown> | undefined;
  const timer = setInterval(() => {
    refreshing ??= refreshBinding().catch(error => log("qq.binding_refresh_failed", { error: String(error) })).finally(() => { refreshing = undefined; });
  }, 30_000);
  runtime = {
    status: gateway.status, binding: state.binding, intakeCoverage, deliver,
    reply: item => handler.deliverReply({ ...item, text: relay.replyText(item) }),
    async stop() {
      clearInterval(timer);
      await gateway.stop();
      await Promise.allSettled([inbound, refreshing, handler.drain()]);
      handler.stop();
    },
  };
}
