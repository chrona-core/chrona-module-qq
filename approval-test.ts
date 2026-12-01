/* eslint-disable @typescript-eslint/no-explicit-any -- Offline author test: drives the untyped fake kernel. */
import { strict as assert } from "node:assert";
import { paths } from "chrona/testing";
import { createQqBotState, createQqBotHandler, parseApprovalDecision } from "./bot";
import { approvalBinding, createRelay } from "./relay";

const now = new Date("2026-10-27T05:00:00Z");
const state = createQqBotState(paths.data, "123456");
const challenge = await state.createChallenge({ workspaceId: "workspace", now });
assert.equal((await state.redeem("owner", challenge.code, now)).ok, true);
const binding = (await state.binding())!;
const id = "abcdef12-1234-1234-1234-123456789abc", title = "删除远程备份";
let failure: unknown = null;
let authorized = true, revokeBeforeSubmit = false;
let open = [{ id, title }];
const calls: any[] = [], replies: string[] = [];
const relay = createRelay({ publicUrl: null, download: async () => { throw new Error("no downloads"); },
  notify: async () => { throw new Error("Approval replies must not send a separate notice"); },
  call: async (target, args) => {
    calls.push({ target, args });
    if (target === 'notify.approval-decision') {
      if (failure) throw failure;
      if (revokeBeforeSubmit) authorized = false;
      if (!authorized) return { status: 'forbidden' };
      const matches = open.filter(item => item.id.startsWith(String(args.approval)));
      if (matches.length !== 1) return { status: matches.length ? 'ambiguous' : 'missing' };
      return { status: 'resolved', title: matches[0]!.title };
    }
    return null;
  },
});
const handler = createQqBotHandler({ state, now: () => now, resolveApproval: relay.resolveApproval,
  chat: { send: async () => { throw new Error("Approval must not reach chat"); } },
  reply: async (_owner, _id, text) => { replies.push(text); },
  enqueueFinal: async () => { throw new Error("Fresh text approval must reply passively"); },
});
let sequence = 0;
async function text(content: string, owner = "owner") {
  await handler.onMessage({ id: `text-${++sequence}`, openid: owner, content, quoted: "", timestamp: now.toISOString() });
  return replies.at(-1);
}
async function click(action: string) {
  const decision = parseApprovalDecision({ button: `approval:${id}:${action}` })!;
  assert.ok(decision);
  return relay.resolveApproval(binding, decision);
}
assert.equal(await text("批准 abcdef12"), `【Chrona】已批准：${title}`);
for (const command of ["批准 abcdef12 始终", "approve abcdef12 always", "拒绝 abcdef12 always", "同意 abcdef12 始终"]) {
  const before = calls.length;
  assert.match((await text(command))!, /不支持始终允许/);
  assert.equal(calls.length, before);
}
assert.equal(await text("拒绝 abcdef12"), `【Chrona】已拒绝：${title}`);
assert.equal(await click("once"), `【Chrona】已批准：${title}`);
assert.equal(parseApprovalDecision({ button: `approval:${id}:always` }), null);
assert.equal(await click("deny"), `【Chrona】已拒绝：${title}`);
assert.deepEqual(calls.at(-1), { target: 'notify.approval-decision', args: { channel: 'chrona_qqbot', binding: approvalBinding(binding), approval: id, decision: 'deny' } });
revokeBeforeSubmit = true;
assert.match(await click('deny'), /未获审批授权/);
revokeBeforeSubmit = false;
const blockedCalls = calls.length;
assert.match(await click('once'), /未获审批授权/);
assert.equal(calls.length, blockedCalls + 1);
authorized = true;
failure = new Error("failed");
assert.equal(await text("批准 abcdef12"), "【Chrona】审批未处理，请在网页上操作。");
await assert.rejects(click("once"), e => e === failure);
failure = null;
open = [];
assert.equal(await text("批准 abcdef12"), "【Chrona】没有找到这条待批准事项，可能已经处理过了。");
open = [{ id, title }, { id: "abcdef12-0000", title: "other" }];
assert.equal(await text("批准 abcdef12"), "【Chrona】编号对应多条审批，请多写几位。");
const before = calls.length;
await text("批准 abcdef12", "stranger");
assert.equal(calls.length, before);
console.log("approval text/button approve, deny, errors and owner regressions passed");
