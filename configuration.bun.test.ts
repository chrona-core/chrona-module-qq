import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createQqBotState } from "./bot";
import { approvalBinding } from "./relay";

const appId = "12345";
const workspaceId = "workspace-a";
const now = new Date("2026-11-24T03:00:00Z");

async function inTemporaryDirectory(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "qq-configuration-"));
  try { await run(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

test("binding challenges are AppID-scoped, expire at the deadline and have a single winner", () => inTemporaryDirectory(async dir => {
  const state = createQqBotState(dir, appId), otherApp = createQqBotState(dir, "67890");
  const expired = await state.createChallenge({ workspaceId, ttlMinutes: 0, now });
  const deadline = new Date(expired.expiresAt);
  expect(deadline.getTime() - now.getTime()).toBe(60_000);
  expect(await state.challengePending(new Date(deadline.getTime() - 1))).toBe(true);
  expect(await state.challengePending(deadline)).toBe(false);
  expect(await state.redeem("owner-a", expired.code, deadline)).toEqual({ ok: false, reason: "expired" });
  const challenge = await state.createChallenge({ workspaceId, ttlMinutes: 61, now });
  expect(Date.parse(challenge.expiresAt) - now.getTime()).toBe(3_600_000);
  expect(await otherApp.redeem("owner-a", challenge.code, now)).toEqual({ ok: false, reason: "no_challenge" });
  const restored = createQqBotState(dir, appId);
  const attempts = await Promise.all([state.redeem("owner-a", challenge.code.toLowerCase(), now), restored.redeem("owner-b", challenge.code, now)]);
  const winner = attempts.find(result => result.ok);
  expect(attempts.filter(result => result.ok)).toHaveLength(1);
  expect(attempts.find(result => !result.ok)).toEqual({ ok: false, reason: "no_challenge" });
  const original = await restored.binding();
  expect(winner).toEqual({ ok: true, binding: original });
  expect(original).toMatchObject({ appId, workspaceId, boundAt: now.toISOString() });
  expect(await otherApp.binding()).toBeNull();
  await expect(restored.createChallenge({ workspaceId: "workspace-b", replace: true, now })).rejects.toThrow("bound workspace");
  const replacement = await restored.createChallenge({ workspaceId, replace: true, now });
  const result = await state.redeem("owner-c", replacement.code, new Date(now.getTime() + 1));
  expect(result).toMatchObject({ ok: true, binding: { openid: "owner-c", appId, workspaceId } });
  expect(approvalBinding((await restored.binding())!)).not.toBe(approvalBinding(original!));
}));
