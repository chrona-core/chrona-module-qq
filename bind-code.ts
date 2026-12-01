import { createQqBotState } from "./bot";

/** Local stopped-service maintenance; the QQ application owns its binding state format. */
export async function createBindingCode(input: { dataDir: string; appId: string; workspaceId: string; ttlMinutes: number; replace: boolean }) {
  return createQqBotState(input.dataDir, input.appId).createChallenge(input);
}

if (import.meta.main) console.log(JSON.stringify(await createBindingCode(JSON.parse(await Bun.stdin.text()))));
