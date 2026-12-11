import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEDICATED_PLATFORM, QqForeignQuote, type QqBinding, type QqChatPort, type QqReplyItem } from './bot';

type Image = { name: string; mime: string; base64: string };
type Reply = { id: string; text: string };
type Status = { found: boolean; commandState?: string; execution?: { runId: string; state: string | null; active: boolean | null; terminalConfirmed: boolean; streamPending: boolean } | null; supplemental?: boolean; replyGenerated?: boolean; reply?: Reply | null };
type Delivery = 'pending' | 'platform-accepted' | 'platform-rejected' | 'retryable-rejection' | 'outcome-unknown' | 'outbox-queued' | 'withheld';
type Route = { quoteRef?: string; quoteId?: string; boundAt?: string; owner: string; workspace: string; receivedAt: string; session: string; reply?: Reply; delivery?: Delivery; externalId?: string; complete?: boolean };
type FollowUpDecision = 'start' | 'pause' | 'cancel';
type FollowUpDelivery = { outcome: 'accepted'; receiptRef: string | null } | { outcome: 'rejected'; retryable: boolean; error: string } | { outcome: 'uncertain'; error: string };
const FOLLOW_UP_QUOTE_RETENTION_MS = 30 * 24 * 3_600_000;
const followUpDecisions = new Map<string, FollowUpDecision>([['开始', 'start'], ['暂停', 'pause'], ['取消', 'cancel']]);
type FollowUp = { owner: string; workspace: string; boundAt: string; session: string; text: string; waitHours: number; pursuitId?: string; receipt?: string; acceptedAt?: string; recordedAt?: string; decision?: { value: FollowUpDecision; receivedAt: string; requestId: string; text: string; recorded?: boolean } };
type State = { current: Record<string, string>; requests: Record<string, Route>; notifications: Record<string, { owner: string; workspace: string; boundAt?: string; text: string }>; followUps?: Record<string, FollowUp> };
type Options = {
  dataDir: string;
  call: (target: string, args: Record<string, unknown>) => Promise<unknown>;
  binding: () => Promise<QqBinding | null>;
  authorizeFollowUpReply?: (key: string, pursuitId: string, session: string) => Promise<boolean>;
  deliver: (item: QqReplyItem) => Promise<string>;
};
const belongs = (route: { owner: string; workspace: string }, binding: QqBinding | null) =>
  !!binding && route.owner === binding.openid && route.workspace === binding.workspaceId;

const ownerRoute = (owner: QqBinding) => ({ owner: owner.openid, workspace: owner.workspaceId });

export function createChatConversations({ dataDir, call, binding, authorizeFollowUpReply, deliver }: Options) {
  const file = join(dataDir, 'chat-routing.json');
  let queue = Promise.resolve<unknown>(undefined);
  const delivering = new Set<string>();
  function serial<T>(work: () => Promise<T>) {
    const next = queue.then(work);
    queue = next.catch(error => console.error(JSON.stringify({ component: 'qq', event: 'chat_route_failed', error: String(error) })));
    return next;
  }
  async function load(): Promise<State> {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { current: {}, requests: {}, notifications: {} };
      throw error;
    }
  }
  async function save(state: State) {
    const now = Date.now();
    for (const item of Object.values(state.followUps ?? {})) {
      if (!item.recordedAt || item.decision && !item.decision.recorded ||
          now <= Date.parse(item.recordedAt) + item.waitHours * 3_600_000 + FOLLOW_UP_QUOTE_RETENTION_MS) continue;
      // Chat owns the history. Keep the original key and proof for delivery reconciliation.
      item.text = '';
      if (item.decision) item.decision.text = '';
    }
    await mkdir(dataDir, { recursive: true });
    await writeFile(file + '.next', JSON.stringify(state), { mode: 0o600 });
    await rename(file + '.next', file);
  }
  async function chat<T>(operation: string, args: Record<string, unknown>): Promise<T> {
    const result = await call(`chat.channel-${operation}`, args);
    return (result && typeof result === 'object' && 'json' in result && typeof result.json === 'string' ? JSON.parse(result.json) : result) as T;
  }
  async function recordFollowUp(state: State, item: FollowUp) {
    if (item.receipt && !item.recordedAt) {
      const result = await chat<{ at: string } | null>('record-notice', { id: item.session, requestId: item.receipt, text: item.text, ...(item.pursuitId ? { pursuitId: item.pursuitId } : {}) });
      if (!result) throw Error('Original conversation no longer accepts notices');
      item.recordedAt = result.at;
      await save(state);
    }
    if (item.decision && !item.decision.recorded) {
      const result = await chat<{ id: string } | null>('record-notice', { id: item.session, requestId: item.decision.requestId, text: item.decision.text, userReply: true, ...(item.pursuitId ? { pursuitId: item.pursuitId } : {}) });
      if (!result) throw Error('Original conversation no longer accepts replies');
      item.decision.recorded = true;
      await save(state);
    }
  }
  async function bound() {
    const owner = await binding();
    if (!owner) throw Error('QQ owner is not bound');
    return owner;
  }
  const ownerKey = (owner: QqBinding) => createHash('sha256').update(JSON.stringify([owner.workspaceId, owner.openid])).digest('hex');
  const status = (route: Route, requestId: string) => chat<Status | null>('status', { id: route.session, requestId });
  return {
    quote: (marker: string, request: string, session: string) => serial(async () => {
      const unavailable = { available: false } as const;
      const owner = await binding(), state = await load();
      const route = Object.hasOwn(state.requests, request) ? state.requests[request] : undefined;
      if (!owner || !route || !belongs(route, owner) || route.boundAt !== owner.boundAt || route.session !== session || route.quoteRef !== marker || !route.quoteId) return unavailable;
      const quoted = Object.values(state.requests).find(item => item.externalId === route.quoteId && item.session === session &&
        item.boundAt === owner.boundAt && belongs(item, owner));
      const followUp = Object.values(state.followUps ?? {}).find(item => item.receipt === route.quoteId && item.session === session &&
        item.boundAt === owner.boundAt && belongs(item, owner));
      const text = quoted?.reply?.text || followUp?.text;
      return text ? { available: true as const, text: text.slice(0, 8000) } : unavailable;
    }),
    send: (input: Omit<Parameters<QqChatPort['send']>[0], 'attachments'> & { attachments?: Image[] }) => {
      const receivedAt = input.receivedAt ?? new Date().toISOString();
      return serial(async () => {
        const owner = await bound(), state = await load(), key = ownerKey(owner);
        const requestId = input.externalId;
        let route = Object.hasOwn(state.requests, requestId) ? state.requests[requestId] : undefined;
        if (route && !belongs(route, owner)) throw Error('QQ message delivery owner changed');
        const previous = route && !route.complete && !route.delivery ? await status(route, requestId) : undefined;
        if (!route || previous?.found === false || previous?.supplemental && previous.commandState === 'prepared') {
          const quoted = input.quotedExternalId;
          const currentSession = route?.session ?? state.current[key];
          const reply = quoted && Object.values(state.requests).find(row => row.externalId === quoted);
          const previousFollowUp = quoted && Object.values(state.followUps ?? {}).find(item => item.receipt === quoted);
          const notification = quoted && Object.hasOwn(state.notifications, quoted) ? state.notifications[quoted] : undefined;
          if (reply && (!belongs(reply, owner) || reply.session !== currentSession || reply.boundAt !== undefined && reply.boundAt !== owner.boundAt) ||
            previousFollowUp && (!belongs(previousFollowUp, owner) || previousFollowUp.session !== currentSession || previousFollowUp.boundAt !== owner.boundAt) ||
            notification && (!belongs(notification, owner) || notification.boundAt !== undefined && notification.boundAt !== owner.boundAt)) {
            throw new QqForeignQuote('引用消息不属于当前会话。');
          }
          const questions = Object.entries(state.followUps ?? {}).filter(([, item]) =>
            item.receipt && item.session === currentSession && item.boundAt === owner.boundAt && belongs(item, owner));
          for (const [, item] of questions) await recordFollowUp(state, item);
          const quotedQuestion = quoted ? questions.find(([, item]) => item.receipt === quoted) : undefined;
          const quote = input.quotedText || (reply && reply.reply?.text) || quotedQuestion?.[1].text ||
            (notification && belongs(notification, owner) ? notification.text : undefined);
          const quoteRef = quoted && !quote ? createHash('sha256').update(JSON.stringify([key, requestId, quoted])).digest('hex') : undefined;
          const decision = followUpDecisions.get(input.text.trim());
          if (decision && !input.attachments?.length) {
            const candidates = quoted ? (quotedQuestion ? [quotedQuestion] : []) : questions;
            if (candidates.some(([, item]) => item.decision?.requestId === requestId)) {
              return { reply: '【Chrona】已记录答复，可在 Mind 查看处理结果。' };
            }
            const eligible: FollowUp[] = [];
            for (const [key, item] of candidates) {
              if (!item.recordedAt || item.decision || Date.parse(receivedAt) > Date.parse(item.recordedAt) + item.waitHours * 3_600_000) continue;
              if (item.pursuitId && await authorizeFollowUpReply?.(key, item.pursuitId, item.session)) eligible.push(item);
              if (eligible.length > 1) break;
            }
            if (eligible.length === 1) {
              const question = eligible[0]!;
              question.decision = { value: decision, receivedAt, requestId, text: input.text };
              await save(state);
              await recordFollowUp(state, question);
              return { reply: '【Chrona】已记录答复，可在 Mind 查看处理结果。' };
            }
          }
          const session = route?.session ?? state.current[key] ?? (await chat<{ id: string }>('open', { requestKey: createHash('sha256').update(JSON.stringify([key, requestId])).digest('hex') })).id;
          if (!route) {
            state.current[key] = session;
            route = { owner: owner.openid, workspace: owner.workspaceId, boundAt: owner.boundAt, receivedAt, session,
              ...(quoteRef && quoted ? { quoteRef, quoteId: quoted } : {}) };
            Object.defineProperty(state.requests, requestId, { value: route, enumerable: true, writable: true });
            await save(state);
          }
          const result = await chat<Status | null>('send', { id: session, requestId, text: input.text, images: input.attachments ?? [], ...(quote ? { quote: quote.slice(0, 8000) } : route.quoteRef ? { quoteRef: route.quoteRef } : {}) });
          if (!result) {
            if (state.current[key] === session) delete state.current[key];
            route.complete = true;
            await save(state);
            return { reply: '【Chrona】会话已不存在，请重新发送。' };
          }
        }
        return {};
      });
    },
    newSession: () => serial(async () => {
      const owner = await bound(), state = await load();
      // In-flight replies stay attached to the QQ message and Chat session that produced them.
      const key = ownerKey(owner);
      if (state.current[key]) { delete state.current[key]; await save(state); }
      return { ok: true };
    }),
    attach: async ({ name, mime, bytes }: { name: string; mime: string; bytes: Uint8Array }) => {
      if (bytes.length > 2 * 1024 * 1024) throw Error('单张图片须小于2MiB');
      return { name: name.slice(0, 200), mime, base64: Buffer.from(bytes).toString('base64') };
    },
    externalId: (messageId: string, externalId: string) => serial(async () => {
      const state = await load(), route = Object.values(state.requests).find(row => row.reply?.id === messageId);
      if (route && route.externalId !== externalId) { route.externalId = externalId; await save(state); }
    }),
    deliverFollowUp: (input: { key: string; session: string; text: string; owner: QqBinding; waitHours: number; pursuitId?: string }, send: () => Promise<FollowUpDelivery>, authorize?: () => Promise<boolean>) => serial(async (): Promise<FollowUpDelivery> => {
      const { key, session, text, owner, waitHours, pursuitId } = input;
      const state = await load(), current = await binding();
      if (!Number.isInteger(waitHours) || waitHours < 1 || waitHours > 168 || state.current[ownerKey(owner)] !== session ||
          !belongs(ownerRoute(owner), current) || current?.boundAt !== owner.boundAt) {
        return { outcome: 'rejected', retryable: false, error: 'Original QQ conversation or binding changed' };
      }
      state.followUps ??= {};
      if (Object.hasOwn(state.followUps, key)) return { outcome: 'uncertain', error: 'The notification already has a send reservation' };
      if (authorize) {
        try {
          if (!await authorize()) return { outcome: 'rejected', retryable: false, error: 'Original follow-up authorization was withdrawn' };
        } catch (error) {
          console.error(JSON.stringify({ component: 'qq', event: 'follow_up_authorization_failed', error: String(error) }));
          return { outcome: 'rejected', retryable: true, error: 'Original follow-up authorization is temporarily unavailable' };
        }
      }
      const item: FollowUp = { ...ownerRoute(owner), boundAt: owner.boundAt, session, text, waitHours, pursuitId };
      Object.defineProperty(state.followUps, key, { value: item, enumerable: true, configurable: true });
      await save(state);
      const result = await send();
      if (result.outcome === 'rejected') {
        delete state.followUps[key];
        await save(state);
      } else if (result.outcome === 'accepted' && result.receiptRef) {
        item.receipt = `qq:out:${result.receiptRef.slice(`${DEDICATED_PLATFORM}:`.length)}`;
        item.acceptedAt = new Date().toISOString();
        await save(state);
        try { await recordFollowUp(state, item); }
        catch (error) {
          console.error(JSON.stringify({ component: 'qq', event: 'follow_up_notice_store_failed', error: String(error) }));
          return { outcome: 'uncertain', error: 'QQ accepted the notification but Chat recording is unconfirmed' };
        }
      }
      return result;
    }),
    followUpStatus: (key: string, coverage: { from: string; through: string } | null, intakeGapAt?: string) => serial(async () => {
      const state = await load(), owner = await binding();
      const item = Object.hasOwn(state.followUps ?? {}, key) ? state.followUps![key] : undefined;
      if (!item?.receipt || item.boundAt !== owner?.boundAt || !belongs(item, owner)) return { receipt: null, acceptedAt: null, reply: null, coveredThrough: null };
      await recordFollowUp(state, item);
      const reply = item.decision ? { value: item.decision.value, receivedAt: item.decision.receivedAt } : null;
      const sameSession = owner && state.current[ownerKey(owner)] === item.session;
      const coverageGap = !sameSession || !!(item.acceptedAt && (coverage && coverage.from > item.acceptedAt || intakeGapAt && intakeGapAt >= item.acceptedAt));
      return { receipt: `${DEDICATED_PLATFORM}:${item.receipt.slice('qq:out:'.length)}`, acceptedAt: item.recordedAt, reply,
        coveredThrough: !coverageGap && item.acceptedAt && coverage ? coverage.through : null, ...(coverageGap ? { coverageGap: true } : {}) };
    }),
    record: (text: string, externalId: string, owner: QqBinding) => serial(async () => {
      const state = await load();
      Object.defineProperty(state.notifications, externalId, {
        value: { ...ownerRoute(owner), boundAt: owner.boundAt, text }, enumerable: true, configurable: true,
      });
      await save(state);
      return { ok: true };
    }),
    requestStatus: async (requestId?: string) => {
      const owner = await binding(), state = await load();
      const entries = Object.entries(state.requests).filter(([, route]) => belongs(route, owner));
      const entry = requestId === undefined ? entries.at(-1) : entries.find(([id]) => id === requestId);
      if (!entry) return { received: false };
      const [id, route] = entry, proof = await status(route, id);
      if (!belongs(route, await binding())) return { received: false };
      return { received: true, requestId: id, receivedAt: route.receivedAt, selection: requestId === undefined ? 'latest-recorded' : 'exact',
        sessionId: route.session, supplemental: proof?.supplemental ? proof.commandState : null, execution: proof?.execution ?? null,
        replyGenerated: proof?.replyGenerated ?? false, replyId: route.reply?.id ?? proof?.reply?.id ?? null, delivery: route.delivery ?? 'no-evidence' };
    },
    recordDeliveryOutcome: (requestId: string, messageId: string, outcome: string, retryable = false) => serial(async () => {
      const state = await load(), route = Object.hasOwn(state.requests, requestId) ? state.requests[requestId] : undefined;
      if (!route || !belongs(route, await binding()) || route.reply?.id !== messageId || route.delivery === 'platform-accepted') return;
      route.delivery = outcome === 'accepted' ? 'platform-accepted' : outcome === 'uncertain' ? 'outcome-unknown' : retryable ? 'retryable-rejection' : 'platform-rejected';
      await save(state);
    }),
    poll: async () => {
      const items = await serial(async () => {
        const state = await load(), owner = await binding(), items: QqReplyItem[] = [];
        for (const [requestId, route] of Object.entries(state.requests)) {
          if (!belongs(route, owner) || route.complete) continue;
          if (route.delivery === 'pending' && !delivering.has(requestId)) {
            route.delivery = route.externalId ? 'platform-accepted' : 'outcome-unknown';
            await save(state);
          }
          if (route.delivery) continue;
          const proof = await status(route, requestId).catch(error => {
            console.error(JSON.stringify({ component: 'qq', event: 'chat_status_failed', error: String(error) }));
            return undefined;
          });
          if (proof === undefined) continue;
          if (proof === null || proof.supplemental && proof.commandState === 'succeeded') {
            route.complete = true;
            await save(state);
            continue;
          }
          if (!proof.reply) continue;
          items.push({ owner: route.owner, workspace: route.workspace, sessionId: route.session, messageId: proof.reply.id, text: proof.reply.text, inReplyTo: requestId, attachments: [] });
        }
        return items;
      });
      for (const item of items) {
        const claimed = await serial(async () => {
          const state = await load(), route = state.requests[item.inReplyTo!];
          if (!route || route.delivery || !belongs(route, await binding())) return false;
          route.reply = { id: item.messageId, text: item.text };
          route.delivery = 'pending';
          await save(state);
          delivering.add(item.inReplyTo!);
          return true;
        });
        if (!claimed) continue;
        let outcome: Delivery = 'outcome-unknown';
        try {
          const result = await deliver(item);
          outcome = result === 'passive' ? 'platform-accepted' : result === 'outbox' ? 'outbox-queued' : result === 'rejected' ? 'platform-rejected'
            : result === 'unbound' || result === 'unconfigured' ? 'withheld' : 'outcome-unknown';
        } catch (error) {
          console.error(JSON.stringify({ component: 'qq', event: 'chat_delivery_failed', error: String(error) }));
        }
        await serial(async () => {
          const state = await load(), route = state.requests[item.inReplyTo!];
          if (route?.delivery === 'pending') { route.delivery = outcome; await save(state); }
        }).finally(() => { delivering.delete(item.inReplyTo!); });
      }
      return serial(async () => {
        const state = await load(), owner = await binding();
        return Object.values(state.requests).some(route => belongs(route, owner) && !route.complete && !route.delivery);
      });
    },
  };
}
export type ChatConversations = ReturnType<typeof createChatConversations>;
