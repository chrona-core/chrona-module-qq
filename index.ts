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
const { promise: startup, resolve: started } = Promise.withResolvers<void>();
async function reply(item: QqReplyItem) {
  await startup;
  return runtime ? runtime.reply(item) : "unconfigured";
}
on("tool", async event => {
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
    await startup;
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
    await startup;
    return { result: await settings(event.args, parseSettings(event.params)) };
  }
  if (event.id === 'observation-points') {
    if (event.caller?.kind !== 'module' || event.caller.module !== 'author') throw new ModelError('forbidden', 'Author is required');
    return { result: { json: JSON.stringify(observationPoints) } };
  }
  if (event.id === "request-status") {
    if (event.caller?.kind !== "owner" && !(event.caller?.kind === "module" && event.caller.module === "mind")) throw new ModelError("forbidden", "QQ request status requires the owner or Mind");
    await startup;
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
    return { result: await runtime.deliver({ idempotencyKey: String(args.key), format: args.format as DeliveryMessage["format"], title: String(args.title), body: String(args.body), link: typeof args.link === "string" ? args.link : null, recipient: typeof args.recipient === "string" ? args.recipient : null,
      ...(typeof args.binding === "string" ? { binding: args.binding } : {}),
      ...(typeof args.followUpSession === "string" ? { followUpKey: typeof args.followUpKey === "string" ? args.followUpKey : undefined, followUpSession: args.followUpSession, followUpHours: Number(args.followUpHours) } : {}),
      ...(typeof args.approval === "string" ? { approval: { id: args.approval, scoped: args.scoped === true } } : {}) }) };
  }
  if (event.id === "reply") {
    const invalid = validateQqFormat(args.format);
    if (invalid) throw new ModelError("invalid", invalid.error);
    let attachments: QqReplyItem["attachments"] = [];
    try { attachments = JSON.parse(String(args.attachments ?? "[]")); } catch { log("qq.reply_attachments_invalid"); }
    return { result: { delivered: await reply({ messageId: String(args.message), sessionId: typeof args.session === "string" ? args.session : null, text: String(args.text), workspace: String(args.workspace),
      inReplyTo: typeof args["in-reply-to"] === "string" ? args["in-reply-to"] : null, attachments, format: args.format as QqReplyItem["format"] }) } };
  }
  throw new Error(`Unknown tool ${event.id}`);
});
// Explicit uses reactivates registration when Notify starts or changes version.
let channelReady: boolean | undefined;
let channelBinding: string | undefined;
on("register", async ({ params }) => {
  const config = parseSettings(params);
  const secret = config.enabled ? await readKernelSecret() : undefined;
  if (runtime && config.appId === runtime.appId && config.publicUrl === runtime.publicUrl && secret === currentSecret) {
    await reportReady(Boolean(channelReady), channelBinding);
  } else {
    await reconcileRuntime(config, secret);
    started();
  }
  return {};
});
// The timestamp orders readiness reports that arrive late.
async function reportReady(ready: boolean, binding?: string) {
  channelReady = ready;
  channelBinding = binding;
  const at = new Date().toISOString();
  try {
    const recipientId = chrona.dependencies.notify;
    if (!recipientId) return false;
    const mount = (tool: string) => applicationCall<{ callbackId: string }>('module-callback.mount', { recipientId, tool });
    const [delivery, status] = await Promise.all([mount('deliver'), mount('follow-up-status')]);
    const reply = await chrona.call({ moduleId: recipientId, tool: "channel" }, { callbackId: delivery.callbackId, statusCallbackId: status.callbackId, channel: DEDICATED_CHANNEL, tool: "deliver", ready, at, approvalCapable: true, followUpCapable: true, ...(binding ? { binding, requestAccess: true } : {}) });
    if (reply && typeof reply === "object" && "error" in reply) throw new Error("Channel registration rejected");
    return true;
  } catch { log("qq.channel_report_failed"); return false; }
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
void startup.then(() => wakePoll());
type QqSettings = { enabled: boolean; appId: string; publicUrl: string; role?: string };
let currentSecret: string | undefined;
let runtime: {
  appId: string;
  publicUrl: string;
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
    log("qq.credential_unavailable", { error: (error as { code?: string }).code ?? "read_failed" });
    return undefined;
  }
}
function parseSettings(raw: unknown): QqSettings {
  const values = raw as Partial<QqSettings> | undefined;
  if (!values || typeof values.enabled !== "boolean" || typeof values.appId !== "string" || typeof values.publicUrl !== "string") throw new ModelError("invalid", "Invalid QQ settings");
  const appId = values.appId.trim(), publicUrl = values.publicUrl.trim();
  if ((values.enabled || appId) && !/^\d{5,20}$/.test(appId)) throw new ModelError("invalid", "QQ AppID must contain 5–20 digits");
  const parsed = URL.parse(publicUrl);
  if (publicUrl && (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash)) throw new ModelError("invalid", "Invalid public URL");
  if (values.role !== undefined && (typeof values.role !== "string" || values.role.length > 3000)) throw new ModelError("invalid", "QQ role prompt must be at most 3000 characters");
  return { enabled: values.enabled, appId, publicUrl, role: values.role ?? "" };
}
async function settings(args: Record<string, unknown>, values: QqSettings) {
  if (args.action === "validate") {
    const input = args.input as Record<string, unknown> | undefined;
    if (input?.action !== "write") throw new ModelError("invalid", "Invalid QQ settings action");
    const candidate = parseSettings(input.values);
    if (candidate.enabled && !await readKernelSecret()) throw new ModelError("invalid", "Save the QQ AppSecret before enabling the gateway");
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
      ...(values.enabled && secret !== currentSecret ? [{ tone: "warning", text: "Restart the gateway to apply the changed QQ credential." }] : [])],
    sections: [{ id: "qq-connection", title: "QQ bot connection", validate: true, fields: [
      { key: "enabled", kind: "boolean", label: "Enable QQ gateway" },
      { key: "appId", kind: "string", label: "AppID", monospace: true },
      { key: "clientSecret", kind: "secret", label: "AppSecret", secretName: "qq_bot", secretField: "clientSecret", configured: Boolean(secret) },
      { key: "publicUrl", kind: "string", label: "Public URL" },
      { key: "role", kind: "string", label: "QQ bot role prompt" },
    ] }],
  };
}

async function reconcileRuntime(configuration: QqSettings, secret: string | undefined) {
  const previous = runtime;
  runtime = undefined;
  currentSecret = secret;
  const configured = configuration.enabled && configuration.appId && secret;
  unavailableDelivery = configured
    ? { outcome: "rejected", retryable: true, error: "QQ gateway is restarting" }
    : { outcome: "rejected", retryable: false, error: "QQ bot is not configured" };
  if (previous) await previous.stop();
  if (previous || !configured) await reportReady(false);
  if (!configured) return;
  const appId = configuration.appId;
  const tokens = createQqTokenSource({ appId, readSecret: async () => secret, log });
  const state = createQqBotState(dataDir, appId);
  const relay = createRelay({ conversations: { ...conversations, async send(input) {
    try { return await conversations.send(input); } finally { wakePoll(); }
  } }, call: (target, args) => applicationCall(target, args), notify: args => chrona.call({ moduleId: chrona.dependencies["notify"]!, tool: "send" }, args, { mode: "async", key: `final:${String(args.key)}` }),
    publicUrl: configuration.publicUrl, download: downloadQqAttachment });
  let recipients = new Set<string>(), reportedBinding: string | null | undefined;
  let accepting = true;
  const delivery = createChronaQqDelivery({ tokens, publicUrl: configuration.publicUrl, allowedRecipients: () => recipients });
  async function refreshBinding() {
    const binding = await state.binding();
    recipients = new Set(binding ? [`${DEDICATED_PLATFORM}:${binding.openid}`] : []);
    // A failed report is repeated on the next status refresh.
    const identity = binding ? approvalBinding(binding) : null;
    if (accepting && reportedBinding !== identity && await reportReady(Boolean(binding), identity ?? undefined)) reportedBinding = identity;
    return binding;
  }
  let statusWrite = Promise.resolve();
  function writeStatus() {
    statusWrite = statusWrite.then(persistStatus);
    return statusWrite;
  }
  async function persistStatus() {
    try {
      const binding = await refreshBinding();
      await state.writeStatus({ updatedAt: new Date().toISOString(), gateway: gateway.status(), token: tokens.status(), bound: Boolean(binding), boundAt: binding?.boundAt ?? null, ownerHash: binding ? ownerHash(binding) : null, challengePending: await state.challengePending(new Date()) });
    } catch { log("qq.status_write_failed"); }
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
    onBound: writeStatus,
  });
  const gateway = createQqGateway({ appId, tokens, log,
    onMessage: message => {
      const receivedAt = new Date().toISOString();
      inbound = inbound.then(async () => { await handler.onMessage({ ...message, receivedAt }); await writeStatus(); }).catch(error => {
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
  await refreshBinding();
  gateway.start();
  const timer = setInterval(writeStatus, 30_000);
  runtime = {
    appId, publicUrl: configuration.publicUrl, status: gateway.status, binding: state.binding, intakeCoverage, deliver,
    reply: item => handler.deliverReply({ ...item, text: relay.replyText(item) }),
    async stop() {
      accepting = false;
      clearInterval(timer);
      await gateway.stop();
      await Promise.allSettled([inbound, statusWrite, handler.drain()]);
      handler.stop();
    },
  };
  await writeStatus();
}
