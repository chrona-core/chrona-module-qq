import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { kernelAgentInputs, kernelAgentOutputs } from "../Chrona/packages/contracts/src/steward";
import { createAgentConversations } from "./agent-conversations";

type Args = Record<string, unknown>;
const dirs: string[] = [];
afterEach(async () => { for (const path of dirs.splice(0)) await rm(path, { recursive: true, force: true }); });
async function directory() { const path = await mkdtemp("/tmp/chrona-conversation-contracts-"); dirs.push(path); return path; }
const at = "2026-11-08T12:00:00.000Z";
test.each(["web", "mcp", "qq"] as const)("%s preserves the admitted kernel request and private context across restart", async source => {
  const dataDir = await directory(), replies: Args[] = [], prompts: string[] = [];
  const admissions: { args: Args; key?: string }[] = [];
  let failRun = true, active = true, clock = 0;
  const call = async (target: string, args: Args = {}, options: { key?: string } = {}): Promise<unknown> => {
    if (target === "agent.run") {
      const input = kernelAgentInputs.run.parse(args);
      expect(options.key).toStartWith(`${source}-run:`);
      admissions.push({ args, key: options.key }); prompts.push(input.prompt);
      if (failRun) { failRun = false; throw new Error("lost run receipt"); }
      return kernelAgentOutputs.run.parse({ runId: "run-1", contextId: "private-context", status: "running", active: true });
    }
    if (target === "agent.read") {
      expect(kernelAgentInputs.read.parse(args)).toMatchObject({ runId: "run-1", limit: 100 });
      return kernelAgentOutputs.read.parse({ run: { runId: "run-1", contextId: "private-context", status: active ? "running" : "finished", active }, items: [], nextCursor: null, ended: !active, transcript: [{ at, kind: "text", text: "done" }], interactions: [] });
    }
    throw new Error(`Unexpected call ${target}`);
  };
  const options = { source, dataDir, call, tools: [], reply: (reply: Args) => { replies.push(reply); }, now: () => new Date(Date.parse(at) + clock++ * 1000) };
  let app = createAgentConversations(options);
  await expect(app.send({ text: "process this", requestKey: "one" })).rejects.toThrow("lost run receipt");
  app = createAgentConversations(options);
  const sent = await app.send({ text: "process this", requestKey: "one" });
  expect(prompts).toHaveLength(2); expect(prompts[0]).toBe(prompts[1]);
  expect(admissions[1]).toEqual(admissions[0]);
  expect(prompts[0]).toContain("User message:\nprocess this");
  active = false; await app.poll();
  expect(replies).toHaveLength(1);
  const db = new Database(join(dataDir, "conversations/sessions.sqlite"));
  try {
    const saved = db.query<{ data: string }, [string]>("SELECT data FROM conversations WHERE id=?").get(sent.sessionId)!;
    const state = JSON.parse(saved.data);
    expect(state).toMatchObject({ source, contextId: "private-context", status: "active" });
    app = createAgentConversations(options); await app.poll();
    expect(replies).toHaveLength(1);
    await app.update(sent.sessionId, { status: "ended" });
    expect((await app.session(sent.sessionId)).status).toBe("ended");
  } finally { db.close(); }
});
