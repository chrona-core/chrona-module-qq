import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../../chrona-module-chat/engine/channels';
import { CoreMindStore } from '../../chrona-module-mind/core-store';
import { CoreMindService } from '../../chrona-module-mind/core-service';
import { syncFollowUps } from '../../chrona-module-mind/core-follow-up';
import { RUNTIME_ACCESS } from '../../chrona-module-mind/core-runtime';
import { createNotify } from '../../chrona-module-notify/notify';
import { openStore } from '../../chrona-module-notify/test-storage';
import { testDirectory } from '../../chrona-module-notify/test-directory';
import { createChatConversations } from '../chat-conversations';
import type { QqBinding, QqReplyItem } from '../bot';

test.each([
  ['开始', true, 'active', false],
  ['暂停', false, 'waiting', true],
  ['取消', true, 'ended', true],
] as const)('QQ and Chat share their original conversation across restarts and handle %s', async (answer, quoted, expectedStatus, paused) => {
  const dir = await mkdtemp(join(tmpdir(), 'qq-chat-'));
  await mkdir(join(dir, 'notify'));
  const notifyStore = openStore(join(dir, 'notify'));
  const mindStore = new CoreMindStore(join(dir, 'mind'));
  let done = false, failBeforeChat = true, loseReceipt = true, loseNotice = true, revision = 'v1';
  let noticeCalls = 0;
  const submissions: { contextId?: string; prompt: string; turnSource: Parameters<Store['hookScope']>[0] }[] = [];
  const store = new Store(join(dir, 'chat'), join(dir, 'content'), async (target, args) => {
    if (target === 'agent.providers') return { items: [{id:'pi', available:true, hash:revision, revision, capabilities:{conversation:true,images:true}}] };
    if (target === 'agent.run') {
      submissions.push(args);
      return {runId:'run-' + submissions.length, contextId:'ctx', status:'running'};
    }
    if (target === 'agent.read') return {run:{runId:args.runId,status:done?'finished':'running',active:!done},items:[],interactions:[],nextCursor:null,ended:done,transcript:done?[{id:'answer',kind:'text',text:'first answer'}]:[]};
    throw Error(`Unexpected call ${target}`);
  });
  store.version = 'chat-v1';
  const origin = {moduleId:'qq-id',name:'qq'};
  let binding: QqBinding = {version:1,appId:'test',openid:'bound-owner',workspaceId:'workspace',boundAt:'fixture'};
  const delivered: QqReplyItem[] = [];
  const service = new CoreMindService(mindStore, { now: () => '2026-11-24T03:00:00.000Z' });
  const create = () => createChatConversations({dataDir:join(dir,'qq'),binding:async()=>binding,deliver:async item=>{delivered.push(item); return 'passive';},
    authorizeFollowUpReply: async (_key, id, session) => service.followUpRoute(`mind-follow-up:${id}`, session, true)?.sourceModuleId === origin.moduleId,
    call:async(target,args)=>{
    const { id, requestId, text, images, quote, requestKey } = args as any;
    if (target==='chat.channel-open') return {json:JSON.stringify({id:store.create('pi',[],requestKey,false,false,origin).id})};
    if (target==='chat.channel-status') return {json:JSON.stringify(await store.channelStatus(id,origin.moduleId,requestId))};
    if (target === 'chat.channel-record-notice') {
      noticeCalls++;
      const notice = store.recordChannelNotice(id, origin.moduleId, requestId, text, args.userReply === true, args.pursuitId as string | undefined);
      if (loseNotice) { loseNotice = false; throw Error('Chat recording interrupted'); }
      return { json: JSON.stringify(notice) };
    }
    if (failBeforeChat) { failBeforeChat = false; throw Error('send interrupted before Chat'); }
    const output = await store.channelMessage(id,origin,requestId,text,images,quote);
    if (loseReceipt) { loseReceipt=false; throw Error('reply lost'); }
    return {json:JSON.stringify(output)};
  }});
  try {
    let qq = create();
    const first = {channel:'chrona_qqbot' as const,key:'qq:dm' as const,workspaceId:'workspace',externalId:'message-1',text:'first'};
    await expect(qq.send(first)).rejects.toThrow('send interrupted before Chat');
    qq = create();
    await qq.poll();
    expect(submissions).toHaveLength(0);
    await expect(qq.send(first)).rejects.toThrow('reply lost');
    qq = create();
    await qq.send(first);
    expect(submissions).toHaveLength(1);
    const session = store.list()[0];
    expect(session.origin).toEqual(origin);
    expect(store.get(session.id).messages[0].text).toBe('first');
    done = true;
    await qq.poll(); await qq.poll();
    expect(delivered).toMatchObject([{text:'first answer',sessionId:session.id,inReplyTo:'message-1'}]);
    expect(await qq.requestStatus('message-1')).toMatchObject({replyGenerated:true,delivery:'platform-accepted'});
    expect(store.get(session.id).messages.at(-1).run.transcript[0].text).toBe('first answer');
    const now = new Date('2026-11-24T03:00:00Z'), at = now.toISOString();
    const scope = { sessionId: session.id };
    const owner = { role: 'owner', subject: 'owner', scopes: [{}] } as const;
    service.ingest({ sourceIdentity: 'chat', epoch: 'live', expectedCheckpointRevision: 0, nextCursor: '1', scopeRevision: 1,
      capturedAt: at, coverage: { complete: true }, events: [{ id: 'evidence', eventId: 'first', cursor: '1', sourceKind: 'chat',
        object: { kind: 'message', id: 'first', revision: 1 }, kind: 'message', actor: 'user', scope, origin: { rootId: session.id },
        occurredAt: at, receivedAt: at, scopeRevision: 1, content: { text: 'first', truncated: false } }] }, RUNTIME_ACCESS);
    const state = mindStore.read();
    service.settings({ actionKey: 'settings', expectedRevision: state.settings.revision, expectedVisibilityRevision: state.visibilityRevision,
      patch: { followUpEnabled: true } }, { ...owner, scopes: [{}] });
    const notice = 'Mind asks once in the original conversation';
    const refs = state.evidence.map(item => item.id);
    const pursuit = service.recordFinding({ actionKey: 'finding', semanticKey: 'first-follow-up', expectedVisibilityRevision: state.visibilityRevision,
      goal: notice, scope, evidenceRefs: refs, completionCriteria: ['Owner sees the result'], askInOrigin: true },
    { ...RUNTIME_ACCESS, execution: { actor: 'fixture', runRef: 'understand' } }, refs).value!;
    const directory = testDirectory('qq', 'qq-id');
    directory.modules.push({ id: 'mind-id', name: 'mind', activeHash: 'h', status: 'active' });
    directory.tools.push({ target: 'qq.follow-up-status', moduleId: 'qq-id', inputSchema: {} });
    const mind = { kind: 'module', module: 'mind', moduleId: 'mind-id', hash: 'h' } as const;
    const qqCaller = { kind: 'module', module: 'qq', moduleId: 'qq-id', hash: 'h' } as const;
    let transportSends = 0;
    const recoverable = { key: 'auth-retry', session: session.id, text: notice, owner: binding, waitHours: 24 };
    await expect(qq.deliverFollowUp(recoverable, async () => { throw Error('Must authorize first'); }, async () => { throw Error('Mind unavailable'); })).resolves.toMatchObject({ outcome: 'rejected', retryable: true });
    await expect(qq.deliverFollowUp(recoverable, async () => ({ outcome: 'rejected', retryable: false, error: 'Platform reject' }), async () => true)).resolves.toMatchObject({ outcome: 'rejected', error: 'Platform reject' });
    const notify = createNotify({ store: notifyStore, publicUrl: null,
      authorizeFollowUp: async (_module, key, id) => service.followUpRoute(key, id)?.sourceModuleId === 'qq-id',
      listModules: async () => directory.modules, describeTools: async () => directory.tools,
      call: async (target, args) => {
        expect(target).toBe('qq.deliver');
        const text = `${args.title}\n\n${args.body}`;
        const result = await qq.deliverFollowUp({ key: String(args.key), session: String(args.followUpSession), text, owner: binding, waitHours: 24, pursuitId: pursuit.id }, async () => {
          expect(service.followUpRoute(String(args.followUpKey), String(args.followUpSession))?.sourceModuleId).toBe('qq-id');
          transportSends++;
          return { outcome: 'accepted', receiptRef: 'chrona_qq:follow-up' };
        });
        return { callId: 'delivery', status: 'succeeded', output: result };
      }, status: async () => { throw Error('Unexpected status read'); } });
    await notify.refresh();
    notify.handle('channel', { channel: 'qq', tool: 'deliver', ready: true, followUpCapable: true, binding: 'fixture', at }, qqCaller, now);
    const routingOwner = { kind: 'owner', via: null } as const;
    const { channels } = notify.handle('routing', {}, routingOwner, now) as { channels: { receiveRevision: string }[] };
    notify.handle('routing', { receiveChannel: 'qq', allowReceiving: true, receiveRevision: channels[0]!.receiveRevision }, routingOwner, now);
    const step = () => syncFollowUps(mindStore, service, async (target, args) => {
      if (typeof target !== 'object') throw Error('Unexpected system call');
      if (target.tool === 'channel-origin') return { ...store.get(String(args.id)).origin, admission: 'shared' };
      if (target.tool === 'send') return notify.handle('send', args, mind, now);
      const delivery = notify.followUpStatus(args, mind);
      return { status: delivery.status, ...await qq.followUpStatus(delivery.key ?? '', null) };
    }, { chat: 'chat', notify: 'notify' }, now);
    expect(await qq.deliverFollowUp({ key: 'other', session: 'other-session', text: notice, owner: binding, waitHours: 24 },
      async () => { throw Error('Wrong conversation must not send'); })).toMatchObject({ outcome: 'rejected' });
    await step(); await step(); await notify.tick(now);
    qq = create();
    const notices = () => store.get(session.id).messages.filter((message: { text: string }) => message.text.includes(notice));
    const firstPersistedAt = notices()[0]?.at;
    expect(firstPersistedAt).toBeString();
    const deadline = new Date(Date.parse(firstPersistedAt) + 24 * 3_600_000).toISOString();
    const deliveryKey = `module:mind-id:mind-follow-up:${pursuit.id}`;
    expect(await qq.followUpStatus(deliveryKey, { from: deadline, through: deadline })).toMatchObject({ coveredThrough: null, coverageGap: true });
    const decision = { ...first, externalId: 'follow-up-reply', text: answer, receivedAt: deadline, ...(quoted ? { quotedExternalId: 'qq:out:follow-up' } : {}) };
    expect(await qq.send(decision)).toMatchObject({ reply: expect.stringContaining('已记录') });
    await qq.send(decision);
    await step();
    expect(transportSends).toBe(1);
    expect(mindStore.read().pursuits[0]).toMatchObject({ id: pursuit.id, status: 'waiting', waitFor: 'user',
      followUp: { deadline } });
    expect(notices()).toHaveLength(1);
    await step();
    expect(noticeCalls).toBe(3);
    expect(mindStore.read().pursuits[0]).toMatchObject({ id: pursuit.id, status: expectedStatus, paused, followUp: { phase: 'closed' } });
    expect(transportSends).toBe(1);
    expect(store.get(session.id).messages.filter((message: { text: string }) => message.text === answer)).toHaveLength(1);
    expect(submissions).toHaveLength(1);
    done = false;
    await qq.send({ ...first, externalId: 'ordinary-after-follow-up', text: '开始', quotedExternalId: 'qq:out:follow-up' });
    expect(submissions[1]?.prompt).toBe(`开始\n\nQuoted message supplied with this input:\n${notices()[0].text}`);
    expect(store.hookScope(submissions[1]!.turnSource)).toEqual({ channelModuleId: origin.moduleId });
    done = true;
    await qq.poll();
    revision = 'v2';
    await qq.send({...first,externalId:'message-2',text:'old context'});
    await qq.poll();
    expect(submissions).toHaveLength(3);
    expect(submissions[2]).toMatchObject({ contextId: 'ctx', prompt: 'old context' });
    await qq.newSession();
    await expect(qq.send({ ...decision, externalId: 'quoted-from-another-session', quotedExternalId: 'qq:out:follow-up' })).rejects.toThrow('不属于当前会话');
    binding = {...binding,openid:'new-owner'};
    expect(await qq.requestStatus('message-1')).toEqual({received:false});
    await qq.send({...first,externalId:'message-3',text:'fresh start'});
    expect(submissions).toHaveLength(4);
    expect(submissions[3].contextId).toBeUndefined();
    expect(store.list()).toHaveLength(2);
  } finally { store.close(); mindStore.close(); notifyStore.close(); await rm(dir,{recursive:true,force:true}); }
});
