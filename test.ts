import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { startModule, paths } from "chrona/testing";

// [QQ-001] Starting the module must not opt in to a gateway connection.
const { settingsSchema } = await Bun.file(join(paths.module, "module.json")).json();
assert.equal(settingsSchema.gatewayEnabled.schema.default, false);
assert.equal(settingsSchema.gatewayEnabled.apply, "restart");
assert.equal(Object.hasOwn(settingsSchema, "enabled"), false);

// [QQ-021] A missing credential leaves the enabled gateway unready without failing registration.
const registrations: Record<string, unknown>[] = [];
const module = await startModule("unconfigured-harness.ts", { stubs: {
  "module-callback.mount": args => ({ callbackId: `mounted-${args.tool}` }),
  "notify.channel": (args: Record<string, unknown>) => { registrations.push(args); return { ready: args.ready }; },
} });
const now = "2026-10-23T00:00:00Z";
try {
  const params = { gatewayEnabled: true, appId: "12345", publicUrl: "", role: "" };
  const register = () => module.send({ trigger: { kind: "register", id: "register", firedAt: now }, now, params });
  assert.equal((await register()).error, "Secret not configured");
  assert.equal(registrations.length, 0);
  assert.equal((await register()).error, undefined);
  const deliver = () => module.send({ trigger: { kind: "tool", id: "deliver", firedAt: now, args: { key: "n1", title: "t", body: "b" }, caller: { kind: "module", module: "notify", moduleId: "notify", hash: "h" } }, now, params: {} });
  assert.deepEqual((await deliver()).result?.result, { outcome: "rejected", retryable: false, error: "QQ bot is not configured" });
  assert.equal((await register()).error, undefined);
  assert.equal(registrations.length, 2);
  for (const { at, ...registration } of registrations) {
    assert.equal(typeof at, "string");
    assert.deepEqual(registration, { callbackId: "mounted-deliver", statusCallbackId: "mounted-follow-up-status", channel: "chrona_qqbot", tool: "deliver", ready: false, approvalCapable: true, followUpCapable: true });
  }
  const unconfiguredReply = await module.send({ trigger: { kind: "tool", id: "reply", firedAt: now, args: { session: "s", message: "m", text: "hello", workspace: "w" } }, now, params: {} });
  assert.equal(unconfiguredReply.error, undefined);
  assert.deepEqual(unconfiguredReply.result?.result, { delivered: "unconfigured" });
  assert.deepEqual((await deliver()).result?.result, { outcome: "rejected", retryable: false, error: "QQ bot is not configured" });
  assert.equal(existsSync(join(paths.data, "network-attempts")), false);
} finally { await module.stop(); }
