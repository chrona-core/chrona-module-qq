import { splitQqContent } from "./official";
import { createHash } from "node:crypto";
import { isReplyImage, type ApprovalDecision, type QqBinding, type QqChatPort, type QqReplyItem } from "./bot";
import type { QqAttachment } from "./official";
import type { ChatConversations } from "./chat-conversations";

/** Everything the QQ module asks of Chrona, as routed calls (`chrona.call`): `chat.*`, `approvals.*`, `notify.send`. */
export type Call = (target: string, args: Record<string, unknown>) => Promise<unknown>;
type Attachment = { name: string; ref: string | null; mime: string; size: number };
type Download = (attachment: QqAttachment) => Promise<{ name: string; mime: string; bytes: Uint8Array }>;
type ChatImage = NonNullable<Parameters<ChatConversations['send']>[0]['attachments']>[number];

/** Files stay with the channel conversation. Never expose a local path. */
export function qqReplyText(message: { text: string; attachments: Attachment[] }, publicUrl: string | null, sessionId: string | null) {
  const link = publicUrl && sessionId ? `${publicUrl.replace(/\/$/, "")}/chat?conversation=${encodeURIComponent(sessionId)}` : null;
  return [message.text, ...message.attachments.map(file => link && file.ref ? `${file.name}：${link}` : `${file.name}（请在 Chrona 网页查看附件）`)].join("\n\n");
}

export function approvalBinding(binding: QqBinding) {
  return createHash('sha256').update(JSON.stringify([binding.appId, binding.workspaceId, binding.openid, binding.boundAt])).digest('hex');
}

/** `call` is sync (resolves to the tool's result); `notify` is an async call to notify.send. */
/** What the QQ module asks notify.send for: a final reply to the bound owner. */
export type FinalNotice = { key: string; level: "now"; title: string; body: string; recipient: string; responds: true; session?: string };
export function createRelay({ call, notify, publicUrl, download, conversations }: { conversations?: Pick<ChatConversations, "send" | "newSession" | "externalId" | "record"> & { attach: (file: Awaited<ReturnType<Download>>) => Promise<ChatImage>; file?: (messageId: string, ref: string) => Promise<{ base64: string; mime: string }> }; call: Call; notify: (args: FinalNotice) => Promise<unknown>; publicUrl: string | null; download: Download }) {
  function app() { if (!conversations) throw new Error("QQ conversation application is unavailable"); return conversations; }
  const send: QqChatPort["send"] = async input => {
    // `/new` clears the current private-message route.
    if (input.text.trim() === "/new" && !input.attachments?.length) {
      await app().newSession();
      return { reply: "【Chrona】已开始新会话。" };
    }
    if ((input.attachments?.length ?? 0) > 10) throw new Error("Too many attachments");
    const attachments = [];
    for (const attachment of input.attachments ?? []) {
      const file = await download(attachment);
      attachments.push(await app().attach(file));
    }
    return app().send({ ...input, attachments, ...(input.quotedExternalId ? { quotedExternalId: `qq:out:${input.quotedExternalId}` } : {}) });
  };
  return {
    send,
    /** The text QQ shows for a pushed reply: the reply plus links to its files. */
    replyText: (item: Pick<QqReplyItem, "text" | "attachments" | "sessionId">) => qqReplyText(item, publicUrl, item.sessionId),
    /** The bound owner's decision on one open approval, addressed by an id prefix. */
    async resolveApproval(binding: QqBinding, decision: ApprovalDecision) {
      const channel = { channel: 'chrona_qqbot', binding: approvalBinding(binding) };
      const result = await call('notify.approval-decision', { ...channel, approval: decision.ref, decision: decision.decision });
      if (!result || typeof result !== 'object' || !('status' in result) || result.status === 'forbidden')
        return '【Chrona】此入口未获审批授权，请在网页处理审批。';
      if (result.status === 'ambiguous') return '【Chrona】编号对应多条审批，请多写几位。';
      if (result.status === 'missing') return '【Chrona】没有找到这条待批准事项，可能已经处理过了。';
      if (result.status !== 'resolved' || !('title' in result)) throw Error('Invalid approval result');
      return `【Chrona】已${decision.decision === 'deny' ? '拒绝' : '批准'}：${result.title}`;
    },
    /** The first image of a reply, as bytes for a QQ rich-media upload. */
    async replyImage(item: Pick<QqReplyItem, "messageId" | "attachments">) {
      const image = item.attachments.find(isReplyImage);
      if (!image?.ref) return null;
      const file = await app().file?.(item.messageId, image.ref);
      return file?.base64 ? Buffer.from(file.base64, "base64") : null;
    },
    setExternalId: (messageId: string, externalId: string) => app().externalId(messageId, externalId),
    /** The normal budget may fold this into a digest; never bypass quiet hours/caps. Pinned to its sender. */
    async enqueueFinal(key: string, text: string, recipient: string, sessionId?: string | null, format?: QqReplyItem["format"]) {
      for (const [index, body] of splitQqContent(text, 4000).entries()) await notify({ key: `response:qq-final:${key}${index ? `:${index + 1}` : ""}`,
        level: "now", title: "Chrona", body, recipient, responds: true, ...(format ? { format } : {}), ...(sessionId ? { session: sessionId } : {}) });
    },
    /** A notification QQ accepted joins the QQ conversation, so quoting it works. */
    recordDelivered: (text: string, externalId: string, owner: QqBinding) => app().record(text.slice(0, 8000), externalId, owner),
  };
}
