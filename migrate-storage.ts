import { existsSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { runMigration, storage } from "chrona/storage";

/** Disk conversion is performed offline with the complete kernel/private-data snapshot. */
export function verifyConvertedStorage(directory: string) {
  const root = join(directory, "conversations"), path = join(root, "sessions.sqlite");
  if (existsSync(join(root, "state.json"))) throw Error("Legacy conversation storage requires the one-time offline converter");
  if (!existsSync(path)) return; // No conversation has been created yet.
  const db = new Database(path, { readonly: true });
  try {
    if (db.query<{ quick_check: string }, []>("PRAGMA quick_check").get()?.quick_check !== "ok") throw Error("Conversation database integrity check failed");
    db.query("SELECT id,data FROM conversations LIMIT 1").get();
  } finally { db.close(); }
}
if (import.meta.main) await runMigration(1, 2, () => verifyConvertedStorage(storage.resource("gateway", "tree")));
