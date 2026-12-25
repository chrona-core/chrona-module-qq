/* eslint-disable @typescript-eslint/no-explicit-any -- Offline author test: drives the untyped fake kernel and fetch stubs. */
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startModule } from "chrona/testing";
import { createQqBotState, createQqBotHandler, createQqPassiveReplies, parseApprovalDecision } from "./bot";
import { approvalBinding, createRelay } from "./relay";
import { createChatConversations } from "./chat-conversations";
import { parseC2cEvent, downloadQqAttachment } from "./official";

const fixture = await mkdtemp(join(tmpdir(), "qq-regression-"));
const originalData = process.env.CHRONA_DATA, originalContent = process.env.CHRONA_CONTENT;
const root = join(fixture, "data"), data = join(root, ".chrona-resources/gateway"), content = join(fixture, "content");
process.env.CHRONA_DATA = root; process.env.CHRONA_CONTENT = content;
try {
const now = new Date("2026-10-25T14:00:00Z"), appId = "123456";
const state = createQqBotState(data, appId);
const challenge = await state.createChallenge({ workspaceId: "workspace", now });
assert.equal((await state.redeem("owner", "wrong", now)).ok, false);
assert.equal((await state.redeem("owner", challenge.code, now)).ok, true);
assert.equal((await state.redeem("stranger", challenge.code, now)).ok, false);
assert.equal((await createQqBotState(data, appId).binding())?.openid, "owner");
const binding = (await state.binding())!;
const chats: any[] = [], texts: string[] = [], decisions: any[] = [];
const handler = createQqBotHandler({ state, now: () => now,
  chat: { send: async input => { chats.push(input); return { reply: "done" }; } },
  reply: async (_owner, _id, text) => { texts.push(text); }, enqueueFinal: async () => {},
  resolveApproval: async (_binding, decision) => { decisions.push(decision); return "approved"; },
});
const incoming = { id: "incoming-1", openid: "owner", content: "hello", quoted: "", timestamp: now.toISOString() };
await handler.onMessage(incoming); await handler.onMessage(incoming);
await handler.onMessage({ ...incoming, id: "incoming-2" });
assert.equal(chats.length, 2); assert.notEqual(chats[0].externalId, chats[1].externalId);
await handler.onMessage({ ...incoming, id: "stranger", openid: "stranger" }); assert.equal(chats.length, 2);
await handler.onMessage({ ...incoming, id: "standing", content: "批准 abcdef12 始终" });
assert.equal(decisions.length, 0); assert.equal(chats.length, 2); assert.match(texts.at(-1)!, /不支持始终允许/);
await handler.onMessage({ ...incoming, id: "approval", content: "批准 abcdef12" }); assert.deepEqual(decisions, [{ ref: "abcdef12", decision: "approve" }]);
assert.deepEqual(parseApprovalDecision({ button: "approval:12345678-1234-1234-1234-123456789abc:deny" }), { ref: "12345678-1234-1234-1234-123456789abc", decision: "deny" });
// Replay protection survives restart.
const restarted = createQqBotHandler({ state: createQqBotState(data, appId), now: () => now, chat: { send: async input => { chats.push(input); return { reply: "done" }; } }, reply: async () => {}, enqueueFinal: async () => {} });
await restarted.onMessage(incoming); assert.equal(chats.length, 2);
let reservations = 0;
const passive = createQqPassiveReplies(async () => { reservations++; throw new Error("network uncertain"); }, () => now.getTime());
for (let i = 0; i < 4; i++) await assert.rejects(passive(incoming, "reply"));
assert.equal(await passive(incoming, "reply"), false); assert.equal(reservations, 4);

const markdownSequences: [number, string | undefined][] = [];
const markdownReply = createQqPassiveReplies(async (_openid, _id, _text, seq, _item, format) => {
  markdownSequences.push([seq, format]);
}, () => now.getTime());
const markdown = { format: "markdown" as const, messageId: "out", sessionId: null, workspace: binding.workspaceId,
  text: "x".repeat(2001), inReplyTo: incoming.id, attachments: [{ name: "image.png", ref: "file", mime: "image/png", size: 1 }] };
assert.equal(await markdownReply(incoming, markdown.text, markdown), true);
assert.equal(await markdownReply(incoming, "last"), true);
assert.equal(await markdownReply(incoming, "over quota"), false);
assert.deepEqual(markdownSequences, [[1, "markdown"], [3, "markdown"], [4, undefined]]);

const calls: any[] = [], notices: any[] = [];
const routedCall = async (target: string, args: Record<string, unknown>) => {
  calls.push({ target, args });
  if (target === "chat.channel-open") return { json: JSON.stringify({ id: "chat-session-1" }) };
  if (target === "chat.channel-send") return { json: JSON.stringify({ accepted: true }) };
  if (target === "chat.channel-status") return { json: JSON.stringify({ found: true, commandState: "succeeded", replyGenerated: false, reply: null }) };
  if (target === "notify.approval-decision") return { status: "resolved", title: "approval" };
  return {};
};
const conversations = createChatConversations({
  dataDir: join(fixture, "relay"), call: routedCall as any, binding: async () => binding, deliver: async () => "passive",
});
const relay = createRelay({ conversations, publicUrl: null, download: async a => ({ name: a.name, mime: "image/png", bytes: new Uint8Array([1]) }), notify: async args => { notices.push(args); }, call: routedCall });
const parsed = parseC2cEvent({ id: "picture", author: { user_openid: "owner" }, content: "", timestamp: now.toISOString(), attachments: [{ url: "https://gchat.qpic.cn/image", filename: "image.png", content_type: "image/png" }] })!;
assert.equal(parsed.attachments?.length, 1);
await relay.send({ workspaceId: binding.workspaceId, key: "qq:dm", channel: "chrona_qqbot", text: "", externalId: parsed.id, attachments: parsed.attachments });
assert.deepEqual(calls.map(c => c.target), ["chat.channel-open", "chat.channel-send"]);
assert.deepEqual(calls[1].args.images, [{ name: "image.png", mime: "image/png", base64: "AQ==" }]);
await relay.resolveApproval(binding, { ref: "abcdef12", decision: "approve" });
assert.equal(calls.at(-1)?.target, "notify.approval-decision");
assert.equal(calls.at(-1)?.args.approval, "abcdef12");
await relay.enqueueFinal("event-a", "a", "chrona_qq:owner"); await relay.enqueueFinal("event-b", "b", "chrona_qq:owner");
assert.notEqual(notices[0].key, notices[1].key); assert.equal(notices[0].recipient, "chrona_qq:owner");
const image = await downloadQqAttachment(parsed.attachments![0], async () => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { "content-type": "application/octet-stream" } }));
assert.equal(image.mime, "image/png");
await assert.rejects(downloadQqAttachment({ url: "https://evil.invalid/image", name: "x", mime: "image/png" }, async () => { throw new Error("must not fetch"); }));

// The real entry's deliver handler -> bot -> official transport, with all network stubbed in the child.
await mkdir(data, { recursive: true });
// [QQ-021] Only the kernel retries lifecycle registration. A live binding change has its own report.
const registrations: Record<string, unknown>[] = [];
let rejectChannel = true, failMount = false, credentialReads = 0;
const start = () => startModule("offline-harness.ts", { stubs: {
  "module-callback.mount": args => {
    if (failMount && args.tool === "deliver") throw new Error("Mount unavailable");
    return { callbackId: `mounted-${args.tool}` };
  },
  "secrets.get": () => {
    if (++credentialReads === 1) throw new Error("Credential read failed");
    return { value: { clientSecret: "fake-next-secret" } };
  },
  "notify.channel": args => {
    registrations.push(args);
    return rejectChannel ? { error: "unavailable", message: "Channel unavailable" } : { ready: args.ready };
  },
} });
let mod = await start();
try {
  let params = { gatewayEnabled: true, appId, publicUrl: "", role: "" };
  const time = now.toISOString();
  const register = (settings = params) => mod.send({ trigger: { kind: "register", id: "register", firedAt: time }, now: time, params: settings });
  assert.match((await register({ ...params, appId: "bad" })).error!, /AppID/);
  assert.equal((await register()).error, "Credential read failed");
  assert.equal(registrations.length, 0);
  assert.equal((await register()).error, "Channel unavailable");
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0]?.ready, true);
  assert.equal(await Bun.file(join(data, "status.json")).exists(), false);
  const deliver = async (key: string, extra: Record<string, unknown> = {}) => mod.send({ trigger: { kind: "tool", id: "deliver", firedAt: now.toISOString(), args: { key, title: "Title", body: "**markdown**", recipient: `chrona_qq:${binding.openid}`, ...extra }, caller: { kind: "module", module: "notify", moduleId: "notify", hash: "h" } }, now: now.toISOString(), params: {} });
  assert.equal((await deliver("explicit", { format: "markdown" })).result?.result.outcome, "accepted");
  assert.equal((await deliver("default")).result?.result.outcome, "accepted");
  assert.equal(registrations.length, 1);
  rejectChannel = false;
  failMount = true;
  assert.equal((await register()).error, "Mount unavailable");
  assert.equal(registrations.length, 1);
  failMount = false;
  assert.equal((await register()).error, undefined);
  assert.equal(registrations.length, 2);
  assert.equal(registrations.at(-1)?.binding, approvalBinding(binding));
  assert.equal(credentialReads, 2);
  for (const format of [null, "html", 3]) {
    const invalid = (await deliver("bad", { format })).result?.result;
    assert.equal(invalid.outcome, "rejected"); assert.match(invalid.error, /^invalid:/);
  }
  const payloads = (await readFile(join(root, "offline-payloads.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(payloads.length, 2); assert.equal(payloads[0].msg_type, 2); assert.equal(payloads[0].markdown.content, "Title\n\n**markdown**"); assert.equal(payloads[1].msg_type, 0);
  const { notifications } = JSON.parse(await readFile(join(data, "chat-routing.json"), "utf8"));
  assert.deepEqual(Object.values(notifications), [
    { owner: binding.openid, boundAt: binding.boundAt, workspace: binding.workspaceId, text: "Title\n\n**markdown**" },
    { owner: binding.openid, boundAt: binding.boundAt, workspace: binding.workspaceId, text: "Title\n\n**markdown**" },
  ]);
  assert.equal(mod.calls.filter((c: { params: { target?: unknown } }) => String(targetName(c.params.target)).startsWith("chat.")).length, 0);
  const replacement = await state.createChallenge({ workspaceId: binding.workspaceId, replace: true, now });
  const rebound = await state.redeem("replacement", replacement.code, now);
  assert.ok(rebound.ok);
  rejectChannel = true;
  const stale = () => deliver("stale", { binding: approvalBinding(binding) });
  assert.equal((await stale()).result?.result.outcome, "rejected");
  assert.equal(registrations.at(-1)?.binding, approvalBinding(rebound.binding));
  rejectChannel = false;
  await stale();
  await stale();
  assert.equal(registrations.length, 4);
  assert.equal(registrations.at(-1)?.binding, approvalBinding(rebound.binding));

  const setting = async (args: Record<string, unknown>) => {
    const reply = await mod.send({ trigger: { kind: "tool", id: "settings", firedAt: now.toISOString(), args, caller: { kind: "owner", via: null } }, now: now.toISOString(), params });
    assert.equal(reply.error, undefined);
    return reply.result!.result;
  };
  assert.deepEqual((await setting({ action: "read" })).values, params);
  const next = { gatewayEnabled: true, appId: "654321", publicUrl: "https://chrona.example", role: "" };
  assert.equal((await setting({ action: "validate", input: { action: "write", values: next } })).ok, true);
  await mod.stop();
  params = next;
  mod = await start();
  assert.equal((await register()).error, undefined);
  const switched = await setting({ action: "read" });
  assert.deepEqual(switched.values, next);
  assert.match(switched.banners[1].text, /not bound/);
  assert.equal(JSON.stringify(switched).includes("fake-next-secret"), false);
  await mod.stop();
  params = { ...next, gatewayEnabled: false };
  mod = await start();
  assert.equal((await register()).error, undefined);
  assert.equal(mod.calls.some(call => call.params.target === "secrets.get"), false);
  assert.deepEqual((await setting({ action: "read" })).values, params);
  assert.equal((await deliver("disabled")).result?.result.retryable, false);
  assert.equal(registrations.at(-1)?.ready, false);

} finally { await mod.stop(); }
console.log("binding, authorization, replay, approval, images, relay and entry integration passed");

} finally {
  if (originalData === undefined) delete process.env.CHRONA_DATA; else process.env.CHRONA_DATA = originalData;
  if (originalContent === undefined) delete process.env.CHRONA_CONTENT; else process.env.CHRONA_CONTENT = originalContent;
  await rm(fixture, { recursive: true, force: true });
}

function targetName(raw: unknown): string {
  if (typeof raw === "string") return raw;
  const target = raw as { moduleId: string; tool: string };
  const names: Record<string, string> = {};
  return `${names[target.moduleId] ?? target.moduleId.replace(/-id$/, "")}.${target.tool}`;
}
