import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChatConversations } from "./chat-conversations";
import type { QqBinding, QqReplyItem } from "./bot";

const input = { key: "qq:dm", channel: "chrona_qqbot", workspaceId: "workspace-a", externalId: "request-a", text: "hello" } as const;
const owner: QqBinding = { version: 1, appId: "12345", openid: "owner-a", workspaceId: input.workspaceId, boundAt: "2026-11-24T03:00:00.000Z" };

test("the persisted Chat route belongs to both the QQ owner and workspace", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "qq-chat-key-"));
  let binding: QqBinding | null = owner;
  const sessionKeys: string[] = [], submissions: Record<string, unknown>[] = [];
  const create = () => createChatConversations({ dataDir, binding: async () => binding, deliver: async () => { throw Error("Unexpected delivery"); },
    call: async (target, args) => {
      switch (target) {
        case "chat.channel-open":
          sessionKeys.push(String(args.requestKey));
          return { json: JSON.stringify({ id: `session-${sessionKeys.length}` }) };
        case "chat.channel-send":
          submissions.push(args);
          return { json: JSON.stringify({ accepted: true }) };
        case "chat.channel-status": return { json: JSON.stringify({ found: true }) };
        default: throw Error(`Unexpected call ${target}`);
      }
    },
  });
  try {
    await create().send(input);
    await create().send(input);
    await create().send({ ...input, externalId: "request-a2" });
    for (const replacement of [{ ...owner, openid: "owner-b" }, { ...owner, workspaceId: "workspace-b" }]) {
      binding = replacement;
      const qq = create();
      expect(await qq.requestStatus(input.externalId)).toEqual({ received: false });
      expect(await qq.requestStatus()).toEqual({ received: false });
      await expect(qq.send({ ...input, workspaceId: replacement.workspaceId })).rejects.toThrow("owner changed");
      await qq.send({ ...input, workspaceId: replacement.workspaceId, externalId: `request-${replacement.openid}-${replacement.workspaceId}` });
    }
    binding = null;
    expect(await create().requestStatus(input.externalId)).toEqual({ received: false });
    binding = owner;
    expect(await create().requestStatus(input.externalId)).toMatchObject({ received: true, sessionId: "session-1" });
    expect(new Set(sessionKeys).size).toBe(3);
    expect(submissions.map(({ id, requestId }) => [id, requestId])).toEqual([
      ["session-1", "request-a"], ["session-1", "request-a2"],
      ["session-2", "request-owner-b-workspace-a"], ["session-3", "request-owner-a-workspace-b"],
    ]);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("[QQ-017] concurrent polls reserve one reply and an exact late receipt wins after restart", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "qq-chat-receipt-"));
  const started = Promise.withResolvers<QqReplyItem>(), release = Promise.withResolvers<void>();
  const reply = { id: "reply-run-a", text: "generated answer" };
  let sends = 0, deliveries = 0, committed = false;
  const create = () => createChatConversations({ dataDir, binding: async () => owner,
    call: async (target) => {
      switch (target) {
        case "chat.channel-open": return { json: JSON.stringify({ id: "session-a" }) };
        case "chat.channel-send":
          sends++;
          committed = true;
          throw Error("Chat response lost after commit");
        case "chat.channel-status": return { json: JSON.stringify(committed ? { found: true, replyGenerated: true, reply } : { found: false }) };
        default: throw Error(`Unexpected call ${target}`);
      }
    },
    deliver: async item => {
      if (++deliveries === 1) {
        started.resolve(item);
        await release.promise;
      }
      throw Error("QQ response lost");
    },
  });
  let poll: Promise<void> | undefined;
  try {
    let qq = create();
    await expect(qq.send(input)).rejects.toThrow("Chat response lost after commit");
    qq = create();
    await qq.send(input);
    poll = qq.poll();
    const item = await Promise.race([started.promise, poll.then(() => { throw Error("Poll ended before claiming the reply"); })]);
    expect(item).toMatchObject({ messageId: reply.id, inReplyTo: input.externalId, sessionId: "session-a" });
    await qq.poll();
    expect(await qq.requestStatus(input.externalId)).toMatchObject({ replyId: reply.id, delivery: "pending" });
    expect(deliveries).toBe(1);
    const logged = spyOn(console, "error");
    try {
      release.resolve();
      await poll;
      expect(logged.mock.calls).toContainEqual([JSON.stringify({ component: "qq", event: "chat_delivery_failed", error: "Error: QQ response lost" })]);
    } finally { logged.mockRestore(); }
    qq = create();
    await qq.send(input);
    await qq.poll();
    expect(await qq.requestStatus(input.externalId)).toMatchObject({ replyId: reply.id, delivery: "outcome-unknown" });
    await qq.recordDeliveryOutcome(input.externalId, "unrelated-reply", "accepted");
    expect(await qq.requestStatus(input.externalId)).toMatchObject({ replyId: reply.id, delivery: "outcome-unknown" });
    await qq.recordDeliveryOutcome(input.externalId, reply.id, "accepted");
    await qq.recordDeliveryOutcome(input.externalId, reply.id, "rejected");
    expect(await create().requestStatus(input.externalId)).toMatchObject({ replyId: reply.id, delivery: "platform-accepted" });
    expect([sends, deliveries]).toEqual([1, 1]);
  } finally {
    release.resolve();
    try { await poll; } finally { await rm(dataDir, { recursive: true, force: true }); }
  }
});
