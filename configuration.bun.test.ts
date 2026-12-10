import { expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createQqBotState } from "./bot";
import { configureQq, parseQqConfiguration, readQqConfiguration, readQqSecret } from "./configuration";
import { approvalBinding } from "./relay";

const appId = "12345";
const workspaceId = "workspace-a";
const now = new Date("2026-11-24T03:00:00Z");

async function inTemporaryDirectory(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "qq-configuration-"));
  try { await run(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

test("configuration CLI persists the selected AppID and credential path only", () => inTemporaryDirectory(async dir => {
  const secretFile = join(dir, "synthetic-secret"), configPath = join(dir, "qq-host.json");
  const config = { appId, secretFile, publicUrl: "https://chrona.invalid/" };
  const command = Bun.spawn([process.execPath, join(import.meta.dir, "configuration.ts"), dir], {
    stdin: new Blob([JSON.stringify({ ...config, clientSecret: "synthetic-unpersisted-value" })]), stderr: "pipe",
  });
  expect(await command.exited, await new Response(command.stderr).text()).toBe(0);
  expect(await readQqConfiguration(dir)).toEqual(config);
  expect((await stat(configPath)).mode & 0o777).toBe(0o600);
  const before = await readFile(configPath, "utf8");
  await expect(configureQq(dir, { ...config, secretFile: "relative-key" })).rejects.toThrow("absolute");
  expect(await readFile(configPath, "utf8")).toBe(before);
  expect(before).not.toContain("synthetic-unpersisted-value");
  expect(parseQqConfiguration({ appId: "9".repeat(20), secretFile })).toEqual({ appId: "9".repeat(20), secretFile });
  for (const invalidAppId of [12345, "1234", "9".repeat(21), "1234x"]) {
    expect(() => parseQqConfiguration({ ...config, appId: invalidAppId })).toThrow("appId");
  }
  expect(() => parseQqConfiguration({ ...config, publicUrl: false })).toThrow("publicUrl");
  await writeFile(configPath, "{");
  await expect(readQqConfiguration(dir)).rejects.toThrow(SyntaxError);
}));

test("credential reads require a private regular file and see its current value", () => inTemporaryDirectory(async dir => {
  const path = join(dir, "synthetic-secret");
  await expect(readQqSecret(dir)).rejects.toThrow("private file");
  await writeFile(path, "  synthetic-first\n", { mode: 0o600 });
  expect(await readQqSecret(path)).toBe("synthetic-first");
  await writeFile(path, "synthetic-second\n");
  expect(await readQqSecret(path)).toBe("synthetic-second");
  await chmod(path, 0o640);
  await expect(readQqSecret(path)).rejects.toThrow("private file");
  await chmod(path, 0o600);
  for (const invalid of [" \n", "two words"]) {
    await writeFile(path, invalid);
    await expect(readQqSecret(path)).rejects.toThrow("empty or malformed");
  }
}));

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
