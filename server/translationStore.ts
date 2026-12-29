import { sql } from "drizzle-orm";
import { AsyncLocalStorage } from "node:async_hooks";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import { getDb } from "./db";

/** Lossless: what is read back is byte for byte what was saved. Older plain rows stay readable. */
export const pack = (value: unknown) => {
  const json = JSON.stringify(value);
  return "br:" + brotliCompressSync(Buffer.from(json), { params: { [constants.BROTLI_PARAM_QUALITY]: 10 } }).toString("base64");
};
export const unpack = (payload: string) => JSON.parse(payload.startsWith("br:") ? brotliDecompressSync(Buffer.from(payload.slice(3), "base64")).toString() : payload);
const DAY = 86_400_000;

/** True while a user asks to translate again: saved copies are ignored, then replaced. */
export const fresh = new AsyncLocalStorage<boolean>();

/** Permanent translations shared by all users: one video + language is paid for once. */
let ready: Promise<unknown> | null = null;
const open = async () => {
  const db = await getDb();
  if (!db) return null;
  ready ??= db.execute(sql`CREATE TABLE IF NOT EXISTS translation_cache (cacheKey varchar(191) PRIMARY KEY, payload mediumtext NOT NULL, createdAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await ready;
  // last use, only for rows saved since this version: earlier rows are never expired
  await db.execute(sql`CREATE TABLE IF NOT EXISTS translation_use (cacheKey varchar(191) PRIMARY KEY, lastUsed bigint NOT NULL)`);
  return db;
};

export async function readShared<T>(key: string): Promise<T | null> {
  if (fresh.getStore()) return null;
  try {
    const db = await open();
    if (!db) return null;
    const [rows] = (await db.execute(sql`SELECT payload FROM translation_cache WHERE cacheKey = ${key}`)) as unknown as [{ payload: string }[]];
    if (!rows[0]) return null;
    await db.execute(sql`UPDATE translation_use SET lastUsed = ${Date.now()} WHERE cacheKey = ${key}`);
    return unpack(rows[0].payload) as T;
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
    if (!db) return;
    const [result] = (await db.execute(sql`INSERT IGNORE INTO translation_cache (cacheKey, payload) VALUES (${key}, ${pack(value)})`)) as unknown as [{ affectedRows: number }];
    if (result.affectedRows) await db.execute(sql`REPLACE INTO translation_use (cacheKey, lastUsed) VALUES (${key}, ${Date.now()})`);
    else await db.execute(sql`UPDATE translation_use SET lastUsed = ${Date.now()} WHERE cacheKey = ${key}`);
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

/** Once the complete original is stored, its parts are duplicates. */
export async function dropParts(videoId: string, language: string) {
  const original = `o:${videoId}:${language}`;
  if (!(await readShared(original))) return;
  const db = await open();
  const match = sql`(INSTR(cacheKey, ${`${videoId}:${language}:`}) > 0 OR cacheKey = ${`s:${videoId}:${language}`}) AND cacheKey <> ${original}`;
  await db?.execute(sql`DELETE FROM translation_cache WHERE ${match}`);
  await db?.execute(sql`DELETE FROM translation_use WHERE ${match}`);
}

/** Removes what nobody asked for in six months, and anything saved 20 months ago even if still used.
 *  Returns the removed originals. Phones keep their own copies. */
export async function expireUnused(now = Date.now()) {
  const db = await open();
  if (!db) return [];
  const limit = now - 180 * DAY;
  const [rows] = (await db.execute(sql`SELECT cacheKey FROM translation_use WHERE lastUsed < ${limit}`)) as unknown as [{ cacheKey: string }[]];
  await db.execute(sql`DELETE c FROM translation_cache c JOIN translation_use u ON u.cacheKey = c.cacheKey WHERE u.lastUsed < ${limit}`);
  await db.execute(sql`DELETE FROM translation_use WHERE lastUsed < ${limit}`);
  const oldest = sql`createdAt < FROM_UNIXTIME(${Math.floor((now - 608 * DAY) / 1000)})`;
  const [aged] = (await db.execute(sql`SELECT cacheKey FROM translation_cache WHERE ${oldest}`)) as unknown as [{ cacheKey: string }[]];
  await db.execute(sql`DELETE u FROM translation_use u JOIN translation_cache c ON c.cacheKey = u.cacheKey WHERE c.${oldest}`);
  await db.execute(sql`DELETE FROM translation_cache WHERE ${oldest}`);
  return [...rows, ...aged].filter(row => row.cacheKey.startsWith("o:")).map(row => row.cacheKey.split(":").slice(1));
}
