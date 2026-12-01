import { readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

type QqConfiguration = { appId: string; secretFile: string; publicUrl?: string };
export function parseQqConfiguration(raw: unknown): QqConfiguration {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("QQ configuration must be an object");
  const value = raw as Record<string, unknown>;
  if (typeof value.appId !== "string" || !/^\d{5,20}$/.test(value.appId)) throw new Error("QQ appId is invalid");
  if (typeof value.secretFile !== "string" || !isAbsolute(value.secretFile)) throw new Error("QQ secretFile must be absolute");
  if (value.publicUrl !== undefined && typeof value.publicUrl !== "string") throw new Error("QQ publicUrl must be a string");
  return { appId: value.appId, secretFile: value.secretFile, ...(typeof value.publicUrl === "string" ? { publicUrl: value.publicUrl } : {}) };
}
export async function readQqConfiguration(dataDir: string): Promise<QqConfiguration | null> {
  const path = join(dataDir, "qq-host.json");
  try { return parseQqConfiguration(JSON.parse(await readFile(path, "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      console.error(JSON.stringify({ component: "qq", event: "configuration_missing", error: String(error) }));
      return null;
    }
    throw error;
  }
}
export async function readQqSecret(path: string): Promise<string> {
  const info = await stat(path);
  if (!info.isFile() || (info.mode & 0o077) !== 0 || (typeof process.getuid === "function" && info.uid !== process.getuid())) throw new Error("Secret file must be a private file owned by this user");
  const secret = (await readFile(path, "utf8")).trim();
  if (!secret || /\s/.test(secret)) throw new Error("Secret file is empty or malformed");
  return secret;
}
export async function configureQq(dataDir: string, raw: unknown) {
  const configuration = parseQqConfiguration(raw);
  await writeFile(join(dataDir, "qq-host.json"), JSON.stringify(configuration, null, 2) + "\n", { mode: 0o600 });
}
if (import.meta.main) {
  const dataDir = process.argv[2];
  if (!dataDir) throw new Error("Usage: bun configuration.ts /absolute/qq-data-directory < configuration.json");
  await configureQq(dataDir, JSON.parse(await Bun.stdin.text()));
}
