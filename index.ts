import { applicationCall, chrona, ModelError, on } from "chrona";
import { createHash } from "node:crypto";
import { createChronaQqDelivery, createQqBotHandler, createQqBotState, parseApprovalDecision, DEDICATED_PLATFORM, QqPassiveRejection, type DeliveryMessage, type DeliveryOutcome, type QqBinding, type QqReplyItem } from "./bot";
import { ackQqInteraction, createQqGateway, createQqTokenSource, downloadQqAttachment, sendQqC2c, uploadQqImage, validateQqFormat, type QqLog } from "./official";
import { approvalBinding, createRelay } from "./relay";
import { createChatConversations } from './chat-conversations';
import { readQqConfiguration, readQqSecret } from "./configuration";
import observationPoints from './observation-points.json';

let intakeGapAt: string | undefined;
const log: QqLog = (event, fields = {}) => {
  if (['qq.chat_failed', 'qq.handler_failed', 'qq.inbound_failed'].includes(event)) intakeGapAt = new Date().toISOString();
  console.error(JSON.stringify({ component: 'qq-bot', event, ...fields }));
};
type Args = Record<string, string | boolean | number | undefined>;
// Registered before any await: calls can arrive while the module is still starting.
let inbound = Promise.resolve();
let intakeCoverage = (): { from: string; through: string } | null => null;
let deliver = async (_message: DeliveryMessage): Promise<DeliveryOutcome> => ({ outcome: "rejected", retryable: true, error: "QQ bot is starting" });
// A reply that arrives during startup waits for it (a throw would count as a module failure).
let started!: () => void;
const startup = new Promise<void>(resolve => { started = resolve; });
let reply = async (item: QqReplyItem): Promise<string> => { await startup; return reply(item); };
on("tool", async event => {
  const args = event.args as Args;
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
    const coverage = intakeCoverage();
    await inbound;
    const current = intakeCoverage();
    return { result: await conversations.followUpStatus(String(args.key), current?.from === coverage?.from ? coverage : null, intakeGapAt) };
  }
  if (event.id === "deliver") {
    if (event.caller?.kind !== "module" || event.caller.moduleId !== chrona.dependencies.notify) throw new ModelError("forbidden", "QQ outbox delivery requires Notify");
    const invalid = validateQqFormat(args.format);
    if (invalid) return { result: invalid };
    return { result: await deliver({ idempotencyKey: String(args.key), format: args.format as DeliveryMessage["format"], title: String(args.title), body: String(args.body), link: typeof args.link === "string" ? args.link : null, recipient: typeof args.recipient === "string" ? args.recipient : null,
      ...(typeof args.binding === "string" ? { binding: args.binding } : {}),
      ...(typeof args.followUpSession === "string" ? { followUpKey: typeof args.followUpKey === "string" ? args.followUpKey : undefined, followUpSession: args.followUpSession, followUpHours: Number(args.followUpHours) } : {}),
      ...(typeof args.approval === "string" ? { approval: { id: args.approval, scoped: args.scoped === true } } : {}) }) };
  }
  if (event.id === "reply") {
    let attachments: QqReplyItem["attachments"] = [];
    try { attachments = JSON.parse(String(args.attachments ?? "[]")); } catch { log("qq.reply_attachments_invalid"); }
    return { result: { delivered: await reply({ messageId: String(args.message), sessionId: typeof args.session === "string" ? args.session : null, text: String(args.text), workspace: String(args.workspace),
      inReplyTo: typeof args["in-reply-to"] === "string" ? args["in-reply-to"] : null, attachments }) } };
  }
  throw new Error(`Unknown tool ${event.id}`);
});
// Explicit uses reactivates registration when Notify starts or changes version.
let channelReady: boolean | undefined;
let channelBinding: string | undefined;
on("activated", async () => {
  if (channelReady !== undefined) await reportReady(channelReady, channelBinding);
  return {};
});
// The timestamp orders readiness reports that arrive late.
async function reportReady(ready: boolean, binding?: string) {
  channelReady = ready;
  channelBinding = binding;
  const at = new Date().toISOString();
  try {
    const reply = await chrona.call({ moduleId: chrona.dependencies["notify"]!, tool: "channel" }, { channel: "chrona_qqbot", tool: "deliver", ready, at, approvalCapable: true, followUpCapable: true, ...(binding ? { binding, requestAccess: true } : {}) });
    if (reply && typeof reply === "object" && "error" in reply) throw new Error("Channel registration rejected");
    return true;
  } catch { log("qq.channel_report_failed"); return false; }
}
let conversationBinding = async (): Promise<QqBinding | null> => null;
const conversations = createChatConversations({ dataDir: chrona.paths.data, call: applicationCall, binding: () => conversationBinding(), deliver: item => reply(item),
  authorizeFollowUpReply: async (key, pursuitId, session) => followUpAllowed(key, `mind-follow-up:${pursuitId}`, session, true) });
async function followUpAllowed(deliveryKey: string, key: string, session: string, reply: boolean) {
  const mind = await applicationCall<{ allowed?: boolean }>('mind.follow-up-authorized', { key, session, reply });
  if (mind.allowed !== true) return false;
  const notify = await applicationCall<{ allowed?: boolean }>('notify.follow-up-access', { key: deliveryKey });
  return notify.allowed === true;
}
let polling = false;
setInterval(() => {
  if (polling) return;
  polling = true;
  void conversations.poll().catch(error => log('qq.conversation_poll_failed', { error: String(error) })).finally(() => { polling = false; });
}, 1000);
const configuration = await readQqConfiguration(chrona.paths.data);
const credentials = async () => ({ appId: configuration?.appId, clientSecret: configuration ? await readQqSecret(configuration.secretFile) : undefined });
const appId = await credentials().then(value => value.appId && value.clientSecret ? value.appId : null, error => { log("qq.configuration_failed", { error: String(error) }); return null; });

if (!appId) {
  // Not configured: stay up and report unavailable; notifications wait, replies remain readable on the page.
  log("qq.unconfigured");
  await reportReady(false);
  deliver = async () => ({ outcome: "rejected", retryable: false, error: "QQ bot is not configured" });
  reply = async () => "unconfigured";
  started();
} else {
  const tokens = createQqTokenSource({ appId, readSecret: async () => (await credentials()).clientSecret!, log });
  const state = createQqBotState(chrona.paths.data, appId);
  conversationBinding = () => state.binding();
  const relay = createRelay({ conversations, call: (target, args) => applicationCall(target, args), notify: args => chrona.call({ moduleId: chrona.dependencies["notify"]!, tool: "send" }, args, { mode: "async", key: `final:${String(args.key)}` }),
    publicUrl: configuration?.publicUrl ?? null, download: downloadQqAttachment });
  let recipients = new Set<string>(), reportedBinding: string | null | undefined;
  const delivery = createChronaQqDelivery({ tokens, publicUrl: configuration?.publicUrl ?? null, allowedRecipients: () => recipients });
  async function refreshBinding() {
    const binding = await state.binding();
    recipients = new Set(binding ? [`${DEDICATED_PLATFORM}:${binding.openid}`] : []);
    // A failed report is repeated on the next status refresh.
    const identity = binding ? approvalBinding(binding) : null;
    if (reportedBinding !== identity && await reportReady(Boolean(binding), identity ?? undefined)) reportedBinding = identity;
    return binding;
  }
  async function writeStatus() {
    try {
      const binding = await refreshBinding();
      await state.writeStatus({ updatedAt: new Date().toISOString(), gateway: gateway.status(), token: tokens.status(), bound: Boolean(binding), boundAt: binding?.boundAt ?? null, ownerHash: binding ? createHash("sha256").update(`${DEDICATED_PLATFORM}:${binding.openid}`).digest("hex").slice(0, 12) : null, challengePending: await state.challengePending(new Date()) });
    } catch { log("qq.status_write_failed"); }
  }
  const handler = createQqBotHandler({ state, log, resolveApproval: relay.resolveApproval, chat: { send: relay.send },
    reply: async (openid, messageId, text, msgSeq, item) => {
      const image = item ? await relay.replyImage(item).catch(() => null) : null;
      // Unsupported media stays available through the authenticated web link.
      const mediaFileInfo = image ? await uploadQqImage({ tokens, openid, bytes: image }) ?? undefined : undefined;
      const result = await sendQqC2c({ tokens, openid, content: text, replyTo: messageId, msgSeq, ...(mediaFileInfo ? { mediaFileInfo } : {}) });
      if (result.outcome === "rejected") throw new QqPassiveRejection("QQ rejected the passive reply");
      if (result.outcome !== "accepted") throw new Error("Passive reply outcome is unknown");
      if (item) await relay.setExternalId(item.messageId, `qq:out:${result.messageId}`).catch(() => log("qq.receipt_store_failed"));
    },
    // A replacement owner must not receive an old final reply: pin it to its sender.
    enqueueFinal: (binding: QqBinding, key, text, sessionId) => relay.enqueueFinal(key, text, `${DEDICATED_PLATFORM}:${binding.openid}`, sessionId).then(() => {}),
    onBound: async () => { await writeStatus(); },
  });
  reply = item => handler.deliverReply({ ...item, text: relay.replyText(item) });
  started();
  const gateway = createQqGateway({ appId, tokens, log,
    onMessage: message => {
      const receivedAt = new Date().toISOString();
      inbound = inbound.then(async () => { await handler.onMessage({ ...message, receivedAt }); await writeStatus(); }).catch(error => {
        log('qq.inbound_failed', { error: String(error) });
      });
    },
    onInteraction: interaction => { void (async () => {
      // A button click is the owner's decision only when the bound owner clicked it.
      await ackQqInteraction({ tokens, id: interaction.id }).catch(() => log("qq.interaction_ack_failed"));
      const binding = await refreshBinding(), decision = parseApprovalDecision({ button: interaction.data });
      log("qq.approval_click", { result: decision && binding?.openid === interaction.openid ? await relay.resolveApproval(binding, decision).catch(() => "failed") : "ignored" });
    })(); },
  });
  intakeCoverage = () => {
    const { state, readyAt } = gateway.status();
    if (state !== 'ready' || !readyAt || intakeGapAt && intakeGapAt >= readyAt) return null;
    return { from: readyAt, through: new Date(Date.now() - 1).toISOString() };
  };
  deliver = async message => {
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
  };
  await refreshBinding();
  gateway.start();
  setInterval(() => void writeStatus(), 30_000);
  await writeStatus();
}
