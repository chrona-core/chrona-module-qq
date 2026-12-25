import { expect, test } from "bun:test";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startModule } from "../../Chrona/packages/app-sdk/testing";
import { Store } from "../../chrona-module-chat/engine/channels";
import { createQqBotState } from "../bot";
import { approvalBinding } from "../relay";
import observationPoints from "../observation-points.json";

const appId = "12345", openid = "owner-qq", workspaceId = "workspace-qq";
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const imageLimit = 2 * 1024 * 1024;
const imageAtLimit = Buffer.alloc(imageLimit);
png.copy(imageAtLimit);
const owner = { kind: "owner", via: null } as const;
const notify = { kind: "module", module: "notify", moduleId: "notify", hash: "test-notify" } as const;
const origin = { moduleId: "test-qq", name: "qq" };
const json = (output: unknown) => ({ json: JSON.stringify(output) });

type Frame = { op: number; d: unknown };
type Post = { path: string; content: string; markdown?: { content: string }; msg_type: number; msg_seq: number; msg_id: string };
type RequestStatus = { received: boolean; sessionId?: string; execution?: { runId: string }; replyId?: string; delivery?: string };

function startQqEndpoint() {
  const connections: Bun.ServerWebSocket<undefined>[] = [], frames: Frame[][] = [], posts: Post[] = [];
  const tokenRequests: unknown[] = [], mediaRequests: string[] = [], otherRequests: string[] = [];
  const server = Bun.serve<undefined>({
    hostname: "127.0.0.1", port: 0,
    async fetch(request, server) {
      const { pathname } = new URL(request.url);
      if (pathname === "/qq" && server.upgrade(request)) return;
      if (pathname === "/token" && request.method === "POST") {
        tokenRequests.push(await request.json());
        return Response.json({ access_token: "loopback-token", expires_in: 7200 });
      }
      if (pathname === "/gateway" && request.headers.get("authorization") === "QQBot loopback-token") {
        return Response.json({ url: "wss://gateway.invalid/qq" });
      }
      if (pathname.startsWith("/media/") && request.method === "GET") {
        mediaRequests.push(pathname);
        const headers = { "content-type": "application/octet-stream" };
        if (pathname === "/media/sample.png") return new Response(png, { headers });
        if (pathname === "/media/limit.png") return new Response(imageAtLimit, { headers });
        if (pathname === "/media/oversize.png") return new Response(Buffer.concat([imageAtLimit, Buffer.from([0])]), { headers });
        if (pathname === "/media/invalid.png") return new Response("not an image", { headers });
        return new Response(null, { status: 503 });
      }
      if (pathname.endsWith("/messages") && request.method === "POST" && request.headers.get("authorization") === "QQBot loopback-token") {
        const payload = await request.json() as Omit<Post, "path">;
        posts.push({ path: pathname, ...payload });
        if ((payload.msg_id === "quoted" && payload.msg_seq === 2) || payload.msg_id === "direct-unknown") return Response.json({}, { status: 502 });
        return Response.json({ id: payload.msg_id ? `${payload.msg_id}-${payload.msg_seq}` : `active-${posts.length}` });
      }
      otherRequests.push(`${request.method} ${pathname}`);
      return new Response(null, { status: 404 });
    },
    websocket: {
      open(socket) {
        connections.push(socket);
        frames.push([]);
        socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } }));
      },
      message(socket, message) { frames[connections.indexOf(socket)]!.push(JSON.parse(String(message))); },
    },
  });
  return { server, connections, frames, posts, tokenRequests, mediaRequests, otherRequests };
}

async function until<T>(label: string, read: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 8_000;
  do {
    const result = await read();
    if (result !== undefined) return result;
    await Bun.sleep(15);
  } while (Date.now() < deadline);
  throw Error(`Timed out waiting for ${label}`);
}

function dispatch(socket: Bun.ServerWebSocket<undefined>, sequence: number, type: string, data: unknown) {
  socket.send(JSON.stringify({ op: 0, s: sequence, t: type, d: data }));
}

function message(id: string, content: string, author = openid) {
  return { id, content, author: { user_openid: author }, timestamp: new Date().toISOString() };
}

const guardian = resolve(import.meta.dir, `../../Chrona/packages/process/bin/${process.platform}-${process.arch}/chrona-process-guardian${process.platform === "win32" ? ".exe" : ""}`);

test("[QQ-001] [QQ-007] [QQ-008] [QQ-010] [QQ-013] [QQ-014] [QQ-015] [QQ-016] [QQ-017] [QQ-019] [QQ-020] [QQ-021] QQ resumes and replays against a loopback gateway with the same Chat request and reply", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qq-loopback-"));
  const qq = startQqEndpoint();
  const env = { CHRONA_DATA: join(dir, "qq"), CHRONA_CONTENT: join(dir, "qq-content"), CHRONA_MODULE: process.env.QQ_TEST_PACKAGE ?? resolve(import.meta.dir, "../../release/qq"),
    CHRONA_PROCESS_HELPER: process.env.CHRONA_PROCESS_HELPER ?? guardian, QQ_TEST_ENDPOINT: qq.server.url.href };
  const previous = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  const submissions: Record<string, unknown>[] = [], requests: Record<string, unknown>[] = [], registrations: Record<string, unknown>[] = [];
  const answers = new Map<string, string>();
  let blockedStatus: string | undefined;
  let blockedReads = 0;
  let loseFollowUpRecording = true;
  const followUpDecisions: unknown[] = [];
  const store = new Store(join(dir, "chat"), join(dir, "chat-content"), async (target, args) => {
    if (target === "agent.providers") return { items: [{ id: "test", available: true, hash: "provider", revision: "v1", capabilities: { conversation: true, images: true } }] };
    if (target === "agent.run") {
      submissions.push(args);
      return { runId: `run-${submissions.length}`, contextId: "context-qq", status: "running" };
    }
    if (target === "agent.read") {
      const runId = String(args.runId), answer = answers.get(runId), done = answer !== undefined;
      return { run: { runId, status: done ? "finished" : "running", active: !done }, items: [], interactions: [], nextCursor: null, ended: done,
        transcript: done ? [{ id: `${runId}-answer`, kind: "text", text: answer }] : [] };
    }
    throw Error(`Unexpected Chat effect ${target}`);
  });
  store.version = "chat-test";
  const credentialRead = Promise.withResolvers<void>(), allowCredential = Promise.withResolvers<void>();
  let holdCredential = false, kernelCredential = true;
  let params = { gatewayEnabled: true, appId, publicUrl: "", role: "" };
  const start = () => startModule(join(import.meta.dir, "loopback-qq-harness.ts"), { stubs: {
    "secrets.get": async () => {
      if (holdCredential) { credentialRead.resolve(); await allowCredential.promise; }
      return { value: kernelCredential ? { clientSecret: "loopback-secret" } : {} };
    },
    "module-callback.mount": args => ({ callbackId: `mounted-${args.tool}` }),
    "notify.channel": args => { registrations.push(args); return { ready: args.ready }; },
    "notify.send": () => ({ id: "queued-qq-reply", status: "queued" }),
    "chat.channel-open": args => json({ id: store.create("test", [], String(args.requestKey), false, false, origin).id }),
    "chat.channel-send": async args => {
      requests.push(args);
      const result = await store.channelMessage(String(args.id), origin, String(args.requestId), String(args.text), args.images as Parameters<Store["channelMessage"]>[4], typeof args.quote === "string" ? args.quote : undefined, typeof args.quoteRef === "string" ? args.quoteRef : undefined);
      return result ? { accepted: true } : null;
    },
    "chat.channel-quote": args => store.channelQuote(String(args.runId), origin.moduleId, String(args.quoteRef)),
    "chat.channel-status": async args => {
      if (args.requestId === blockedStatus) {
        blockedReads++;
        throw new Error("Fixture temporarily cannot read Chat status");
      }
      return json(await store.channelStatus(String(args.id), origin.moduleId, String(args.requestId)));
    },
    "chat.channel-record-notice": args => {
      const result = store.recordChannelNotice(String(args.id), origin.moduleId, String(args.requestId), String(args.text), args.userReply === true, String(args.pursuitId));
      if (loseFollowUpRecording) { loseFollowUpRecording = false; throw new Error("Chat persisted the notice but its reply was lost"); }
      return json(result);
    },
    "mind.follow-up-authorized": args => { followUpDecisions.push(args); return { allowed: true }; },
    "notify.follow-up-access": () => ({ allowed: true }),
  } });
  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  const register = async () => {
    const now = new Date().toISOString();
    const response = await runtime!.send({ trigger: { kind: "register", id: "register", firedAt: now }, now, params });
    expect(response.error).toBeUndefined();
  };
  const sendTool = async (id: string, args: Record<string, unknown>, caller: unknown = owner, executionRunId?: string) => {
    const now = new Date().toISOString();
    const call = executionRunId ? { id: "quote-call", key: null, attempt: 1, chain: [], executionRunId } : undefined;
    const response = await runtime!.send({ trigger: { kind: "tool", id, args, caller, call, firedAt: now }, now, params });
    if (response.error) throw Error(response.error);
    return response.result?.result;
  };
  const status = async (requestId: string) => await sendTool("request-status", { requestId }) as RequestStatus;
  const postsFor = (id: string) => qq.posts.filter(post => post.msg_id === id);
  try {
    const gateway = join(env.CHRONA_DATA, ".chrona-resources/gateway");
    const state = createQqBotState(gateway, appId);
    const time = new Date(), { code } = await state.createChallenge({ workspaceId, now: time });
    const binding = await state.redeem(openid, code, time);
    if (!binding.ok) throw Error("Could not bind the synthetic QQ owner");
    runtime = await start();
    const author = { kind: "module", module: "author", moduleId: "author", hash: "test-author" };
    expect(await sendTool("observation-points", {}, author)).toEqual({ json: JSON.stringify(observationPoints) });
    await expect(sendTool("observation-points", {}, notify)).rejects.toThrow("Author is required");
    await expect(sendTool("observation-points", {}, owner)).rejects.toThrow("Author is required");
    const initialSettings = await sendTool("settings", { action: "read" });
    expect(initialSettings).toMatchObject({ version: 1, values: { appId, gatewayEnabled: true, publicUrl: "", role: "" }, managedCredentials: ["qq_bot"],
      banners: [expect.objectContaining({ text: expect.stringContaining("QQ gateway:") }), expect.objectContaining({ text: expect.stringContaining("bound on") })],
      sections: [{ fields: expect.arrayContaining([
        { key: "gatewayEnabled", kind: "boolean", label: "Enable QQ gateway" },
        { key: "clientSecret", kind: "secret", secretName: "qq_bot", secretField: "clientSecret", configured: true, label: "AppSecret" },
      ]) }] });
    expect(JSON.stringify(initialSettings)).not.toContain("loopback-secret");
    expect(registrations).toHaveLength(0);
    await register();
    expect(registrations).toEqual([expect.objectContaining({ ready: true, binding: approvalBinding(binding.binding), requestAccess: true })]);
    kernelCredential = false;
    await expect(sendTool("settings", { action: "validate", input: { action: "write", values: params } }))
      .rejects.toThrow("Save the QQ AppSecret before enabling the gateway");
    kernelCredential = true;
    expect(await sendTool("settings", { action: "read" })).toMatchObject({ values: { appId, gatewayEnabled: true } });
    expect(await sendTool("deliver", { key: "stale", title: "stale", body: "stale", binding: "retired-binding" }, notify))
      .toEqual({ outcome: "rejected", retryable: false, error: "QQ account binding changed before delivery" });
    expect(qq.posts).toHaveLength(0);
    const kernel = { kind: "kernel" };
    const turn = { channelModuleId: origin.moduleId, sourceModuleId: "chat" };
    const hook = (args = turn, caller: unknown = kernel) => sendTool("before-agent-start", args, caller);
    const qqContext = "This is a private QQ bot conversation. Your reply is delivered to the bound QQ owner.";
    expect(await hook()).toEqual({ system: qqContext });
    const legacy = { enabled: true, appId, publicUrl: "", role: "" };
    await expect(sendTool("settings", { action: "validate", input: { action: "write", values: legacy } })).rejects.toThrow("Invalid QQ settings");
    const config = { gatewayEnabled: true, appId, publicUrl: "", role: "角".repeat(3000) };
    for (const [patch, error] of [
      [{ appId: "letters" }, "QQ AppID must contain 5–20 digits"],
      [{ publicUrl: "ftp://example.invalid" }, "Invalid public URL"],
      [{ gatewayEnabled: "yes" }, "Invalid QQ settings"],
      [{ role: "角".repeat(3001) }, "QQ role prompt must be at most 3000 characters"],
    ] as const) {
      const values = { ...config, ...patch };
      await expect(sendTool("settings", { action: "validate", input: { action: "write", values } })).rejects.toThrow(error);
    }
    await expect(sendTool("settings", { action: "unsupported" })).rejects.toThrow("Invalid QQ settings action");
    expect(await sendTool("settings", { action: "validate", input: { action: "write", values: config } })).toEqual({ ok: true, message: "" });
    expect(await hook()).toEqual({ system: qqContext });
    await expect(hook(turn, owner)).rejects.toThrow("QQ hook requires a verified QQ conversation");
    await expect(hook({ ...turn, channelModuleId: "foreign-qq" })).rejects.toThrow("QQ hook requires a verified QQ conversation");
    await expect(hook({ ...turn, sourceModuleId: "foreign-chat" })).rejects.toThrow("QQ hook requires a verified QQ conversation");

    const first = await until("QQ Identify", () => qq.frames[0]?.find(frame => frame.op === 2) && qq.connections[0]);
    dispatch(first, 1, "READY", { session_id: "session-qq" });
    params = config;
    // A dependency refresh remounts callbacks without replacing this live connection.
    const reads = () => runtime!.calls.filter(call => call.params.target === "secrets.get").length;
    const credentialReads = reads();
    await register();
    expect(registrations).toHaveLength(2);
    expect(reads()).toBe(credentialReads);
    expect(await sendTool("settings", { action: "read" })).toMatchObject({ values: config });
    expect(await hook()).toEqual({ system: `${qqContext}\n\n${config.role}` });
    expect(qq.connections).toHaveLength(1);
    expect(qq.tokenRequests).toHaveLength(1);
    const original = { ...message("original", ""), attachments: [{ url: "https://multimedia.nt.qq.com.cn/sample.png", filename: "sample.png", content_type: "image/png", size: png.length }] };
    dispatch(first, 2, "C2C_MESSAGE_CREATE", original);
    const intake = await until("original Chat run", async () => {
      const current = await status("original");
      return current.execution?.runId ? current : undefined;
    });
    expect(intake).toMatchObject({ received: true, execution: { runId: "run-1" }, delivery: "no-evidence" });
    const session = intake.sessionId!;
    const commandsBeforeStatus = [requests.length, submissions.length, postsFor("original").length];
    expect(await status("original")).toMatchObject({ sessionId: session, execution: { runId: "run-1" }, delivery: "no-evidence" });
    expect(await status("not-received")).toEqual({ received: false });
    expect([requests.length, submissions.length, postsFor("original").length]).toEqual(commandsBeforeStatus);
    const saved = store.get(session).messages[0];
    expect(saved).toMatchObject({ role: "user", text: "", attachments: [{ name: "sample.png", size: png.length }] });
    expect(store.image(session, saved.attachments[0].id)).toEqual({ mime: "image/png", base64: png.toString("base64") });
    expect(submissions[0]).toMatchObject({ prompt: "", attachments: [saved.attachments[0].ref] });

    first.close(1012, "fixture disconnect");
    const resumed = await until("QQ Resume", () => qq.frames[1]?.find(frame => frame.op === 6));
    expect(resumed.d).toEqual({ token: "QQBot loopback-token", session_id: "session-qq", seq: 2 });
    const second = qq.connections[1]!;
    dispatch(second, 3, "RESUMED", {});
    dispatch(second, 2, "C2C_MESSAGE_CREATE", original);
    dispatch(second, 4, "C2C_MESSAGE_CREATE", message("stranger", "help", "foreign-owner"));
    await until("stranger refusal after replay", () => postsFor("stranger")[0]);
    expect(postsFor("stranger")).toMatchObject([{ path: "/v2/users/foreign-owner/messages", msg_seq: 1, content: expect.stringContaining("没有使用权限") }]);
    expect([requests.length, submissions.length, qq.mediaRequests.length]).toEqual([1, 1, 1]);

    const prefix = "中".repeat(1999), answer = `${prefix}😀尾`;
    answers.set("run-1", answer);
    const delivered = await until("accepted original reply", async () => {
      const current = await status("original");
      return current.delivery === "platform-accepted" ? current : undefined;
    });
    expect(delivered).toMatchObject({ received: true, requestId: "original", receivedAt: expect.any(String), selection: "exact", replyId: "reply:run-1", sessionId: session,
      replyGenerated: true, supplemental: null, execution: { runId: "run-1", state: "finished", terminalConfirmed: true }, delivery: "platform-accepted" });
    expect(delivered).not.toHaveProperty("readAt");
    expect(await sendTool("request-status", {}, { kind: "module", module: "mind", moduleId: "mind", hash: "test-mind" })).toEqual({ ...delivered, selection: "latest-recorded" });
    expect(await status("not-received")).toEqual({ received: false });
    await expect(sendTool("request-status", { requestId: "original" }, notify)).rejects.toThrow("QQ request status requires the owner or Mind");
    const path = `/v2/users/${openid}/messages`;
    expect(postsFor("original")).toEqual([
      { path, msg_id: "original", msg_seq: 1, msg_type: 0, content: prefix },
      { path, msg_id: "original", msg_seq: 2, msg_type: 0, content: "😀尾" },
    ]);

    await runtime.stop();
    holdCredential = true;
    runtime = await start();
    const registering = register();
    await credentialRead.promise;
    const pendingReply = sendTool("reply", { workspace: "foreign-workspace", message: "startup", text: "Startup" }, notify);
    try {
      expect(await sendTool("deliver", { key: "startup", title: "Startup", body: "Startup" }, notify))
        .toEqual({ outcome: "rejected", retryable: true, error: "QQ bot is starting" });
    } finally { holdCredential = false; allowCredential.resolve(); }
    await registering;
    expect(await pendingReply).toEqual({ delivered: "unbound" });
    expect(await sendTool("settings", { action: "read" })).toMatchObject({ values: config });
    expect(await hook()).toEqual({ system: `${qqContext}\n\n${config.role}` });
    const restarted = await until("QQ Identify after process restart", () => qq.frames[2]?.find(frame => frame.op === 2) && qq.connections[2]);
    dispatch(restarted, 1, "READY", { session_id: "session-after-restart" });
    dispatch(restarted, 2, "C2C_MESSAGE_CREATE", original);
    dispatch(restarted, 3, "C2C_MESSAGE_CREATE", { ...message("quoted", "reply to the receipt"), message_reference: { message_id: "original-1" } });
    await until("quoted Chat run", async () => (await status("quoted")).execution?.runId);
    expect(await status("original")).toEqual(delivered);
    expect(requests[1]).toMatchObject({ id: session, requestId: "quoted", quote: answer });
    expect(submissions[1]).toMatchObject({ prompt: `reply to the receipt\n\nQuoted message supplied with this input:\n${answer}`, contextId: "context-qq" });

    const partial = "x".repeat(2000) + "y".repeat(2000) + "z";
    answers.set("run-2", partial);
    const uncertain = await until("uncertain delivery after a fragment returns HTTP 502", async () => {
      const current = await status("quoted");
      return current.delivery === "outcome-unknown" ? current : undefined;
    });
    expect(uncertain).toMatchObject({ replyId: "reply:run-2", sessionId: session });
    dispatch(restarted, 3, "C2C_MESSAGE_CREATE", message("quoted", "reply to the receipt"));
    dispatch(restarted, 4, "C2C_MESSAGE_CREATE", message("stranger-after", "help", "foreign-owner"));
    await until("stranger refusal after partial delivery replay", () => postsFor("stranger-after")[0]);
    expect(await status("quoted")).toEqual(uncertain);
    expect(postsFor("quoted").map(({ msg_seq, content }) => [msg_seq, content])).toEqual([[1, "x".repeat(2000)], [2, "y".repeat(2000)]]);
    expect([store.list().length, requests.length, submissions.length, qq.mediaRequests.length, qq.posts.length]).toEqual([1, 2, 2, 1, 6]);
    expect(qq.tokenRequests).toEqual(Array.from({ length: 2 }, () => ({ appId, clientSecret: "loopback-secret" })));
    expect(qq.otherRequests).toEqual([]);
    expect(runtime.calls.filter(call => call.params.mode === "async")).toEqual([]);

    const delivery = { key: "notice", title: "Fixture notice", body: "Delivered only to the owner", binding: approvalBinding(binding.binding) };
    await expect(sendTool("deliver", delivery, owner)).rejects.toThrow("QQ outbox delivery requires Notify");
    await expect(sendTool("deliver", delivery, { ...notify, moduleId: "other-notify" })).rejects.toThrow("QQ outbox delivery requires Notify");
    expect(await sendTool("deliver", { ...delivery, recipient: "foreign-owner" }, notify)).toMatchObject({ outcome: "rejected", retryable: false });
    expect(qq.posts).toHaveLength(6);
    expect(await sendTool("deliver", delivery, notify)).toMatchObject({ outcome: "accepted", receiptRef: expect.any(String) });
    expect(qq.posts.at(-1)).toMatchObject({ path, content: expect.stringContaining(delivery.body) });
    expect(qq.posts.at(-1)).not.toHaveProperty("msg_id");

    const image = (file: string, name = file) => ({ url: `https://multimedia.nt.qq.com.cn/${file}`, filename: name, content_type: "image/png" });
    const sample = image("sample.png");
    const rejectedMedia = [
      { id: "eleven", images: Array.from({ length: 11 }, () => sample), fetched: [] },
      { id: "oversize", images: [sample, image("oversize.png")], fetched: ["/media/sample.png", "/media/oversize.png"] },
      { id: "invalid", images: [sample, image("invalid.png")], fetched: ["/media/sample.png", "/media/invalid.png"] },
      { id: "unavailable", images: [sample, image("offline.png")], fetched: ["/media/sample.png", "/media/offline.png"] },
    ];
    for (const [index, rejected] of rejectedMedia.entries()) {
      const beforeMedia = qq.mediaRequests.length;
      dispatch(restarted, 5 + index, "C2C_MESSAGE_CREATE", { ...message(rejected.id, "Do not send partial attachments"), attachments: rejected.images });
      const refusal = await until(`${rejected.id} refusal`, () => postsFor(rejected.id)[0]);
      expect(refusal.content).toContain("处理未完成");
      expect(qq.mediaRequests.slice(beforeMedia)).toEqual(rejected.fetched);
      expect(await status(rejected.id)).toEqual({ received: false });
      expect(requests).toHaveLength(2);
      expect(submissions).toHaveLength(2);
    }
    const ordered = [image("limit.png"), ...Array.from({ length: 9 }, (_, index) => image("sample.png", `sample-${index}.png`))];
    dispatch(restarted, 9, "C2C_MESSAGE_CREATE", { ...message("ten", "ten images"), attachments: ordered });
    await until("Chat accepts the attachment limit", async () => (await status("ten")).execution?.runId);
    const acceptedImages = requests[2]?.images as { name: string; mime: string; base64: string }[];
    expect(acceptedImages.map(({ name, mime }) => ({ name, mime }))).toEqual(ordered.map(({ filename }) => ({ name: filename, mime: "image/png" })));
    expect(Buffer.from(acceptedImages[0]!.base64, "base64").equals(imageAtLimit)).toBe(true);
    expect(submissions[2]).toMatchObject({ prompt: "ten images", attachments: expect.any(Array) });
    blockedStatus = "ten";
    dispatch(restarted, 10, "C2C_MESSAGE_CREATE", message("switch", "/new"));
    expect((await until("session switch", () => postsFor("switch")[0])).content).toContain("已开始新会话");
    dispatch(restarted, 11, "C2C_MESSAGE_CREATE", { ...message("foreign-quote", "old reply"), message_reference: { message_id: "original-1" } });
    expect((await until("cross-session quote rejection", () => postsFor("foreign-quote")[0])).content).toContain("引用消息不属于当前会话");
    dispatch(restarted, 12, "C2C_MESSAGE_CREATE", message("new-session", "new conversation"));
    const next = await until("new Chat run", async () => {
      const current = await status("new-session");
      return current.execution?.runId ? current : undefined;
    });
    expect(next.sessionId).toBeString();
    expect(next.sessionId).not.toBe(session);
    expect(next.execution?.runId).toBe("run-4");
    answers.set("run-3", "Late reply from the original conversation");
    answers.set("run-4", "Reply from the new conversation");
    expect((await until("new conversation reply while the old request is unreadable", () => postsFor("new-session")[0])).content).toBe(answers.get("run-4")!);
    expect(blockedReads).toBeGreaterThan(0);
    expect(postsFor("ten")).toEqual([]);
    blockedStatus = undefined;
    expect((await until("original conversation's late reply", () => postsFor("ten")[0])).content).toBe(answers.get("run-3")!);
    const late = await until("settled late reply receipt", async () => {
      const current = await status("ten");
      return current.delivery === "platform-accepted" ? current : undefined;
    });
    expect(late).toMatchObject({ sessionId: session, execution: { runId: "run-3", terminalConfirmed: true } });
    expect(await status("quoted")).toEqual(uncertain);
    expect(postsFor("quoted")).toHaveLength(2);
    expect(postsFor("ten")).toHaveLength(1);
    expect(postsFor("new-session")).toHaveLength(1);
    store.delete(next.sessionId!, true);
    dispatch(restarted, 13, "C2C_MESSAGE_CREATE", message("missing-session", "original send cannot be replayed"));
    expect((await until("deleted conversation refusal", () => postsFor("missing-session")[0])).content).toContain("会话已不存在，请重新发送");
    expect(submissions).toHaveLength(4);
    dispatch(restarted, 14, "C2C_MESSAGE_CREATE", message("resend", "new send after the explicit refusal"));
    await until("explicit resend opens a usable conversation", async () => (await status("resend")).execution?.runId);
    expect(submissions).toHaveLength(5);
    const currentSession = (await status("resend")).sessionId!;
    expect(currentSession).not.toBe(next.sessionId);

    // Earlier rejected media marked a gap on this gateway session. Establish a fresh READY before delivery.
    dispatch(restarted, 15, "READY", { session_id: "fresh-follow-up-coverage" });
    dispatch(restarted, 16, "C2C_MESSAGE_CREATE", message("ready-barrier", "help", "foreign-owner"));
    await until("fresh QQ intake", () => postsFor("ready-barrier")[0]);
    const pursuit = crypto.randomUUID();
    const followUp = { key: "fixture-follow-up", title: "Mind follow-up", body: "Can Mind continue?", binding: approvalBinding(binding.binding),
      followUpSession: currentSession, followUpKey: `mind-follow-up:${pursuit}`, followUpHours: 24 };
    const followUpStatus = () => sendTool("follow-up-status", { key: followUp.key }, notify);
    const beforeFollowUp = qq.posts.length;
    await expect(sendTool("follow-up-status", { key: followUp.key }, owner)).rejects.toThrow("Follow-up status requires Notify");
    await expect(sendTool("follow-up-status", { key: followUp.key }, { ...notify, moduleId: "other-notify" })).rejects.toThrow("Follow-up status requires Notify");
    await expect(sendTool("deliver", followUp, owner)).rejects.toThrow("QQ outbox delivery requires Notify");
    const rejectedFollowUp = await sendTool("deliver", { ...followUp, followUpSession: session }, notify);
    expect(rejectedFollowUp).toEqual({ outcome: "rejected", retryable: false, error: "Original QQ conversation or binding changed" });
    expect(qq.posts).toHaveLength(beforeFollowUp);
    expect(await sendTool("deliver", followUp, notify)).toEqual({ outcome: "uncertain", error: "QQ accepted the notification but Chat recording is unconfirmed" });
    expect(qq.posts).toHaveLength(beforeFollowUp + 1);
    const evidence = await followUpStatus() as { receipt: string; acceptedAt: string; coveredThrough: string; reply: unknown };
    expect(evidence.receipt).toBe(`chrona_qq:active-${beforeFollowUp + 1}`);
    expect(evidence.acceptedAt).toBeString();
    expect(evidence.coveredThrough).toBeString();
    expect(evidence.reply).toBeNull();
    expect(await sendTool("deliver", followUp, notify)).toEqual({ outcome: "uncertain", error: "The notification already has a send reservation" });
    expect(qq.posts).toHaveLength(beforeFollowUp + 1);
    dispatch(restarted, 17, "C2C_MESSAGE_CREATE", message("decision", "开始"));
    expect((await until("correlated follow-up reply", () => postsFor("decision")[0])).content).toContain("已记录答复");
    expect(await followUpStatus()).toMatchObject({ receipt: evidence.receipt, acceptedAt: evidence.acceptedAt, reply: { value: "start" } });
    expect(followUpDecisions).toEqual([{ key: followUp.followUpKey, session: currentSession, reply: false }, { key: followUp.followUpKey, session: currentSession, reply: true }]);
    expect(store.get(currentSession).messages.filter((item: { channelNotice?: boolean }) => item.channelNotice)).toHaveLength(2);
    dispatch(restarted, 18, "C2C_MESSAGE_CREATE", message("after-follow-up", "/new"));
    await until("session switch after follow-up", () => postsFor("after-follow-up")[0]);
    expect(await followUpStatus()).toMatchObject({ receipt: evidence.receipt, reply: { value: "start" }, coveredThrough: null, coverageGap: true });
    const replyArgs = { workspace: workspaceId, session: currentSession, message: "external-reply", text: "**Direct reply**",
      attachments: JSON.stringify([{ name: "report.txt", ref: "file-ref" }]) };
    expect(await sendTool("reply", { ...replyArgs, workspace: "foreign-workspace" }, notify)).toEqual({ delivered: "unbound" });
    await expect(sendTool("reply", { ...replyArgs, format: "html" }, notify)).rejects.toThrow(/format/i);
    const beforeReply = qq.posts.length;
    expect(await sendTool("reply", { ...replyArgs, "in-reply-to": "resend", format: "text" }, notify)).toEqual({ delivered: "passive" });
    expect(qq.posts.slice(beforeReply)).toEqual([{ path, msg_id: "resend", msg_type: 0, msg_seq: 1,
      content: "**Direct reply**\n\nreport.txt（请在 Chrona 网页查看附件）" }]);
    dispatch(restarted, 19, "C2C_MESSAGE_CREATE", message("direct-unknown", "Cannot confirm this reply"));
    await until("new passive reply target", async () => (await status("direct-unknown")).received || undefined);
    expect(await sendTool("reply", { ...replyArgs, "in-reply-to": "direct-unknown", format: "markdown" }, notify)).toEqual({ delivered: "unknown" });
    expect(postsFor("direct-unknown")).toEqual([expect.objectContaining({ msg_type: 2, markdown: { content: expect.stringContaining("**Direct reply**") } })]);
    expect(runtime.calls.filter(call => call.params.mode === "async")).toEqual([]);
    expect(await sendTool("reply", { ...replyArgs, format: "markdown" }, notify)).toEqual({ delivered: "outbox" });
    const outbox = runtime.calls.filter(call => call.params.mode === "async");
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.params.args).toMatchObject({ recipient: `chrona_qq:${openid}`, session: currentSession, format: "markdown",
      key: "response:qq-final:push:external-reply" });
    expect(String(outbox[0]!.params.args.body)).toContain("report.txt");

    dispatch(restarted, 20, "C2C_MESSAGE_CREATE", message("switch-for-marker", "/new"));
    await until("fresh conversation for quote lookup", () => postsFor("switch-for-marker")[0]);
    dispatch(restarted, 21, "C2C_MESSAGE_CREATE", { ...message("quote-marker", "Look at the quoted message"), message_reference: { message_id: "late-quote" } });
    const markerRun = await until("marker Chat run", async () => (await status("quote-marker")).execution?.runId);
    const marker = String(requests.find(request => request.requestId === "quote-marker")?.quoteRef);
    expect(marker).toMatch(/^[0-9a-f]{64}$/);
    expect(submissions.at(-1)?.prompt).toBe(`Look at the quoted message\n\nQuoted message reference supplied with this input: ${marker}`);
    const chat = { kind: "module", module: "chat", moduleId: "chat", hash: "chat-test" };
    const unavailable = { available: false };
    expect(await sendTool("quote", { marker }, chat, markerRun)).toEqual(unavailable);

    // Simulate late durable receipt evidence for the previously unknown QQ message.
    const journalPath = join(gateway, "chat-routing.json");
    const journal = await Bun.file(journalPath).json();
    const route = journal.requests["quote-marker"];
    journal.requests["older-qq-message"] = { owner: route.owner, workspace: route.workspace, session: route.session, boundAt: route.boundAt,
      receivedAt: route.receivedAt, externalId: "qq:out:late-quote", reply: { id: "late-reply", text: "Confirmed quoted reply" }, delivery: "platform-accepted" };
    await writeFile(`${journalPath}.test`, JSON.stringify(journal));
    await rename(`${journalPath}.test`, journalPath);
    expect(await sendTool("quote", { marker }, chat, markerRun)).toEqual({ available: true, text: "Confirmed quoted reply" });
    expect(await sendTool("quote", { marker }, chat, "run-2")).toEqual(unavailable);
    expect(await sendTool("quote", { marker: "0".repeat(64) }, chat, markerRun)).toEqual(unavailable);
    expect(await sendTool("quote", { marker }, owner, markerRun)).toEqual(unavailable);
    expect(await sendTool("quote", { marker }, chat)).toEqual(unavailable);
    answers.set(markerRun, "Marker reply");
    await until("marker Chat completion", async () => (await status("quote-marker")).delivery === "platform-accepted" || undefined);
    expect(await sendTool("quote", { marker }, chat, markerRun)).toEqual(unavailable);

    const postsBeforeDisable = qq.posts.length;
    const disabled = { ...config, gatewayEnabled: false, publicUrl: "https://example.invalid/chrona" };
    await runtime.stop();
    params = disabled;
    runtime = await start();
    await register();
    expect(await sendTool("settings", { action: "read" })).toMatchObject({ values: disabled, banners: [{ text: "QQ gateway is not running." }, expect.anything()] });
    expect(await sendTool("deliver", delivery, notify)).toEqual({ outcome: "rejected", retryable: false, error: "QQ bot is not configured" });
    expect(qq.posts).toHaveLength(postsBeforeDisable);
    expect(await status("original")).toEqual({ received: false });
    await runtime.stop();
    runtime = await start();
    await register();
    expect(await sendTool("settings", { action: "read" })).toMatchObject({ values: disabled });
    expect(qq.tokenRequests).toHaveLength(2);
  } finally {
    try { await runtime?.stop(); } finally {
      await qq.server.stop(true);
      store.close();
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      await rm(dir, { recursive: true, force: true });
    }
  }
}, 25_000);
