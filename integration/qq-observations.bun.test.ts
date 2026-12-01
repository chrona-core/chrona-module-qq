import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { moduleManifestSchema } from "../../Chrona/packages/contracts/src/steward";
import { testDb } from "../../Chrona/packages/kernel/src/__testing__/test-db";
import { installTestModuleVersion } from "../../Chrona/packages/kernel/src/__testing__/module-release-test-fixture";
import { testModuleProcess } from "../../Chrona/packages/kernel/src/__testing__/module-test-process";
import { handleModuleCall } from "../../Chrona/packages/kernel/src/modules/module-effects";
import { moduleSupervisor } from "../../Chrona/packages/kernel/src/modules/module-supervisor";
import type { StewardPorts } from "../../Chrona/packages/kernel/src/ports";
import qqManifest from "../module.json";
import { createExecutionObservations, executionObservationId } from "../observations";

const manifest = moduleManifestSchema.parse(qqManifest);

test("QQ upgrade drops the old in-memory summary and the router fences the retired sender", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "chrona-qq-observations-"));
  const db = testDb({ injectedAgent: false });
  const databases = await db.$queryRawUnsafe<{ name: string; file: string }[]>("PRAGMA database_list");
  let time = Date.parse("2026-11-22T10:00:00.000Z");
  const received: unknown[] = [];
  const peer = testModuleProcess(async ({ trigger }) => {
    if (trigger.kind !== "tool" || trigger.id !== "observe") throw new Error("Unexpected fixture event");
    received.push({ caller: trigger.caller, args: trigger.args });
    return { result: { json: JSON.stringify({ accepted: true }) } };
  });
  const ports: StewardPorts = { db, dataDir, publicUrl: null, now: () => new Date(time), sandbox: { available: true, isolated: false, startModule: peer.startModule } };
  try {
    const workspaceId = (await db.workspace.create({ data: { name: "QQ observation sender" } })).id;
    const qq = await db.module.create({ data: { workspaceId, name: "qq", status: "active" } });
    const mind = await db.module.create({ data: { workspaceId, name: "mind", status: "active" } });
    const fields = { pointId: "string", eventId: "string", count: "integer", firstAt: "string", lastAt: "string" };
    await installTestModuleVersion(ports, mind, moduleManifestSchema.parse({
      name: "mind", entry: "index.ts", effects: [], tools: [{ name: "observe", description: "Receive isolated QQ reports", visibility: ["modules"],
        parameters: { type: "object", required: ["report"], properties: {
          report: { type: "object", required: Object.keys(fields), additionalProperties: false,
            properties: Object.fromEntries(Object.entries(fields).map(([field, type]) => [field, { type }])) },
        } }, output: { type: "object", properties: { json: { type: "string" } }, required: ["json"] },
      }],
    }));
    const createSender = (hash: string) => {
      const attempts: Promise<void>[] = [];
      const observations = createExecutionObservations(report => {
        const attempt = handleModuleCall(ports, { workspaceId, moduleId: qq.id, hash, manifest }, {
          id: report.eventId, method: "call",
          params: { target: { moduleId: mind.id, tool: "observe" }, args: { report }, mode: "sync", reply: false, timeoutMs: 5000 },
        }).then(response => {
          if ("error" in response) throw Object.assign(Error(response.error.message), { code: response.error.code });
        });
        attempts.push(attempt);
        return attempt;
      }, () => time);
      return { ...observations, attempts, async tick() {
        observations.flush();
        await Promise.resolve();
        await attempts.at(-1);
      } };
    };
    const a = await installTestModuleVersion(ports, qq, manifest, "QQ release A");
    const senderA = createSender(a);
    senderA.failed("run-a-first");
    await senderA.tick();
    time += 1000;
    senderA.failed("run-a-summary");
    await senderA.tick();
    expect(senderA.attempts).toHaveLength(1);

    const b = await installTestModuleVersion(ports, qq, manifest, "QQ release B");
    const senderB = createSender(b);
    time += 59_000;
    await senderB.tick();
    expect(senderB.attempts).toHaveLength(0);
    await expect(senderA.tick()).rejects.toMatchObject({ code: "forbidden" });
    expect(senderA.attempts).toHaveLength(2);
    senderB.failed("run-b-first");
    await senderB.tick();
    time += 60_000;
    await senderB.tick();
    expect(senderB.attempts).toHaveLength(1);
    expect(received).toEqual([
      { caller: { kind: "module", module: "qq", moduleId: qq.id, hash: a }, args: { report: {
        pointId: "qq.execution_failed", eventId: executionObservationId("run-a-first"), count: 1,
        firstAt: "2026-11-22T10:00:00.000Z", lastAt: "2026-11-22T10:00:00.000Z",
      } } },
      { caller: { kind: "module", module: "qq", moduleId: qq.id, hash: b }, args: { report: {
        pointId: "qq.execution_failed", eventId: executionObservationId("run-b-first"), count: 1,
        firstAt: "2026-11-22T10:01:00.000Z", lastAt: "2026-11-22T10:01:00.000Z",
      } } },
    ]);
  } finally {
    await moduleSupervisor(ports).stop();
    await db.$disconnect();
    await rm(dataDir, { recursive: true, force: true });
    await rm(dirname(databases.find(row => row.name === "main")!.file), { recursive: true, force: true });
  }
});
