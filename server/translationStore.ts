import { sql } from "drizzle-orm";
import { AsyncLocalStorage } from "node:async_hooks";
import { getDb } from "./db";

/** True while a user asks to translate again: saved copies are ignored, then replaced. */
export const fresh = new AsyncLocalStorage<boolean>();

/** Permanent translations shared by all users: one video + language is paid for once. */
let ready: Promise<unknown> | null = null;
const open = async () => {
  const db = await getDb();
  if (!db) return null;
  ready ??= db.execute(sql`CREATE TABLE IF NOT EXISTS translation_cache (cacheKey varchar(191) PRIMARY KEY, payload mediumtext NOT NULL, createdAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await ready;
  return db;
};

export async function readShared<T>(key: string): Promise<T | null> {
  if (fresh.getStore()) return null;
  try {
    const db = await open();
    if (!db) return null;
    const [rows] = (await db.execute(sql`SELECT payload FROM translation_cache WHERE cacheKey = ${key}`)) as unknown as [{ payload: string }[]];
    return rows[0] ? (JSON.parse(rows[0].payload) as T) : null;
  } catch (error) {
    ready = null;
    console.warn("[Cache] read failed:", error);
    return null;
  }
}

export async function writeShared(key: string, value: unknown) {
  if (fresh.getStore()) return; // a personal re-translation never changes the shared copy
  try {
    const db = await open();
    await db?.execute(sql`INSERT IGNORE INTO translation_cache (cacheKey, payload) VALUES (${key}, ${JSON.stringify(value)})`);
  } catch (error) {
    ready = null;
    console.warn("[Cache] write failed:", error);
  }
}

/** Maker only: forget every saved copy of a video, so the next translation becomes the original. */
export async function deleteShared(videoId: string) {
  const db = await open();
  await db?.execute(sql`DELETE FROM translation_cache WHERE INSTR(cacheKey, ${videoId + ":"}) > 0`);
}
