import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import type { Express, Request, Response } from "express";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "./db";
import { forgetVideo } from "./textTranslation";
import { deleteShared, fresh, readShared, writeShared } from "./translationStore";
import { adminPage } from "./adminPage";

const DAILY = 20;
const owner = () => process.env.ADMIN_EMAIL || "oussama.sebrou@gmail.com";
const context = new AsyncLocalStorage<string>();
const today = () => new Date().toISOString().slice(0, 10);

let ready: Promise<unknown> | null = null;
async function q<T = any>(query: SQL): Promise<T[]> {
  const db = await getDb();
  if (!db) throw new Error("No database");
  ready ??= (async () => {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS ul_users (device varchar(80) PRIMARY KEY, email varchar(191), codeHash varchar(64), codeExpires bigint, codeTries int DEFAULT 0, codeSentAt bigint, verified int DEFAULT 0, status varchar(12) DEFAULT 'normal', openAt bigint, bonus int DEFAULT 0, reason text, minutes int, seenAt bigint)`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS ul_videos (device varchar(80), video varchar(20), day char(10), title varchar(255), seconds int DEFAULT 0, createdAt bigint, PRIMARY KEY (device, video))`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS ul_calls (id bigint AUTO_INCREMENT PRIMARY KEY, device varchar(80), tokens int, at bigint, INDEX (at))`);
  })().catch(error => { ready = null; throw error; });
  await ready;
  const [rows] = (await db.execute(query)) as unknown as [T[]];
  return rows;
}

/** One row per model request: the source of RPM, RPD, TPM and TPD. */
export function logCall(tokens = 0) {
  void q(sql`INSERT INTO ul_calls (device, tokens, at) VALUES (${context.getStore() ?? "unknown"}, ${tokens}, ${Date.now()})`).catch(error => console.warn("[Usage] call not recorded:", error));
}

const deviceOf = (request: Request) => {
  const id = request.get("x-device-id") || String(request.query.device ?? "");
  return /^[a-z0-9-]{16,64}$/i.test(id) ? id : `ip:${request.ip}`;
};
const userOf = async (device: string) => {
  await q(sql`INSERT INTO ul_users (device, seenAt) VALUES (${device}, ${Date.now()}) ON DUPLICATE KEY UPDATE seenAt = VALUES(seenAt)`);
  return (await q(sql`SELECT * FROM ul_users WHERE device = ${device}`))[0];
};

/** A video the user already processed is always free; only new ones count. */
async function claim(device: string, video: string) {
  const user = await userOf(device);
  const state = { allowed: true, status: user.status as string, openAt: Number(user.openAt) || 0, verified: !!user.verified };
  if ((await q(sql`SELECT 1 FROM ul_videos WHERE device = ${device} AND video = ${video}`)).length) return state;
  const open = user.status === "unlimited" || (user.status === "deferred" && state.openAt <= Date.now());
  const [{ n }] = await q(sql`SELECT COUNT(*) AS n FROM ul_videos WHERE device = ${device} AND day = ${today()}`);
  if (!open && Number(n) >= DAILY) {
    if (!(user.bonus > 0)) return { ...state, allowed: false };
    await q(sql`UPDATE ul_users SET bonus = bonus - 1 WHERE device = ${device}`);
  }
  await q(sql`INSERT IGNORE INTO ul_videos (device, video, day, createdAt) VALUES (${device}, ${video}, ${today()}, ${Date.now()})`);
  return state;
}

async function mail(to: string, subject: string, text: string) {
  const key = process.env.BREVO_API_KEY;
  if (!key) throw new Error("BREVO_API_KEY is not set");
  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ sender: { name: "Understand", email: process.env.MAIL_FROM || owner() }, to: [{ email: to }], subject, textContent: text }),
  });
  if (!response.ok) throw new Error(`Mail ${response.status}`);
}

/** RPM/TPM are the last 60 seconds; the peaks are today's busiest minute. */
function meter(rows: { device: string; m: number; r: number; t: number }[]) {
  const now = Math.floor(Date.now() / 60_000);
  const byMinute = new Map<number, { r: number; t: number }>();
  for (const row of rows) {
    const slot = byMinute.get(Number(row.m)) ?? { r: 0, t: 0 };
    byMinute.set(Number(row.m), { r: slot.r + Number(row.r), t: slot.t + Number(row.t ?? 0) });
  }
  const out = { RPM: 0, TPM: 0, "Peak RPM": 0, "Peak TPM": 0, RPD: 0, TPD: 0 };
  byMinute.forEach(({ r, t }, minute) => {
    if (minute >= now - 1) { out.RPM = Math.max(out.RPM, r); out.TPM = Math.max(out.TPM, t); }
    out["Peak RPM"] = Math.max(out["Peak RPM"], r);
    out["Peak TPM"] = Math.max(out["Peak TPM"], t);
    out.RPD += r;
    out.TPD += t;
  });
  return out;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const isAdmin = (request: Request) => {
  const expected = process.env.ADMIN_KEY;
  return !!expected && expected.length >= 12 && timingSafeEqual(Buffer.from(hash(expected)), Buffer.from(hash(request.get("x-admin-key") ?? "")));
};
const mailsByIp = new Map<string, number>();

export function registerUsage(app: Express) {
  app.use(["/api/translate-batch", "/api/transcribe-segment", "/api/video/translate-stream"], async (request, response, next) => {
    const device = deviceOf(request);
    const raw = String(request.body?.videoId ?? request.query.youtubeUrl ?? "");
    const id = raw.match(/[\w-]{11}(?=$|[?&#])/)?.[0];
    const again = request.get("x-fresh") === "1";
    // translating again spends tokens: it counts as one of the day's videos
    const video = id && again ? `${id}~${today().slice(5)}` : id;
    try {
      if (video && !(await claim(device, video)).allowed) return void response.status(429).json({ error: "Daily limit reached.", daily: true });
    } catch (error) {
      console.warn("[Usage] limit skipped:", error);
    }
    context.run(device, () => fresh.run(again, next));
  });

  const route = (path: string, handle: (device: string, request: Request, response: Response) => Promise<unknown>) =>
    app.post(path, async (request, response) => {
      const key = process.env.APP_ACCESS_KEY?.trim();
      if (!path.startsWith("/admin") && key && request.get("x-app-key") !== key) return void response.status(401).json({ error: "Not authorized." });
      try {
        await handle(deviceOf(request), request, response);
      } catch (error) {
        console.warn(`[Usage] ${path}:`, error);
        response.status(500).json({ error: "Server error." });
      }
    });

  route("/api/quota", async (device, request, response) => response.json(await claim(device, String(request.body.video).slice(0, 20))));

  route("/api/usage", async (device, _request, response) => {
    const user = await userOf(device);
    const [{ n }] = await q(sql`SELECT COUNT(*) AS n FROM ul_videos WHERE device = ${device} AND day = ${today()}`);
    const unlimited = user.status === "unlimited" || (user.status === "deferred" && Number(user.openAt) <= Date.now());
    response.json({ used: Number(n), limit: DAILY, bonus: Number(user.bonus) || 0, unlimited });
  });

  // The original = the first complete translation. Using it is free and never counted.
  const originalKey = (body: any) => (/^[\w-]{11}$/.test(String(body.videoId)) && /^[a-zA-Z-]{2,8}$/.test(String(body.language)) ? `o:${body.videoId}:${body.language}` : null);

  route("/api/original", async (_device, request, response) => {
    const key = originalKey(request.body);
    response.json({ cues: key ? await readShared(key) : null });
  });

  route("/api/original/publish", async (device, request, response) => {
    const key = originalKey(request.body);
    const { cues } = request.body;
    const valid = Array.isArray(cues) && cues.length > 0 && cues.length <= 8000 && cues.every(cue => Number.isFinite(cue?.startMs) && Number.isFinite(cue?.endMs) && typeof cue?.translated === "string" && cue.translated.length <= 600);
    // only from a phone that really processed this video
    if (!key || !valid || !(await q(sql`SELECT 1 FROM ul_videos WHERE device = ${device} AND video = ${request.body.videoId}`)).length) return response.status(400).json({ error: "original" });
    await writeShared(key, cues);
    response.json({ ok: true });
  });

  route("/admin/reset", async (_device, request, response) => {
    if (!isAdmin(request)) return response.status(401).json({ error: "key" });
    const video = String(request.body.video).slice(0, 11);
    if (!/^[\w-]{11}$/.test(video)) return response.status(400).json({ error: "video" });
    await deleteShared(video);
    forgetVideo(video);
    response.json({ ok: true });
  });

  route("/api/video-info", async (device, request, response) => {
    const { video, title, seconds } = request.body;
    await q(sql`UPDATE ul_videos SET title = ${String(title).slice(0, 255)}, seconds = ${Math.round(Number(seconds)) || 0} WHERE device = ${device} AND video = ${String(video)}`);
    response.json({ ok: true });
  });

  route("/api/access/code", async (device, request, response) => {
    const email = String(request.body.email ?? "").trim().toLowerCase();
    const user = await userOf(device);
    const ipKey = `${request.ip}:${today()}`;
    const sent = mailsByIp.get(ipKey) ?? 0;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 190) return response.status(400).json({ error: "email" });
    if (sent >= 6 || Date.now() - Number(user.codeSentAt ?? 0) < 60_000) return response.status(429).json({ error: "wait" });
    const code = String(randomInt(100000, 1000000));
    await mail(email, "Understand verification code", `Your code: ${code}\nرمز التحقق: ${code}\n(10 min)`);
    mailsByIp.set(ipKey, sent + 1);
    await q(sql`UPDATE ul_users SET email = ${email}, verified = 0, codeHash = ${hash(code)}, codeExpires = ${Date.now() + 600_000}, codeTries = 0, codeSentAt = ${Date.now()} WHERE device = ${device}`);
    response.json({ ok: true });
  });

  route("/api/access/verify", async (device, request, response) => {
    const user = await userOf(device);
    await q(sql`UPDATE ul_users SET codeTries = codeTries + 1 WHERE device = ${device}`);
    const valid = user.codeTries < 5 && Number(user.codeExpires) > Date.now() && user.codeHash === hash(String(request.body.code ?? "").trim());
    if (!valid) return response.status(400).json({ error: "code" });
    await q(sql`UPDATE ul_users SET verified = 1, codeHash = NULL WHERE device = ${device}`);
    response.json({ ok: true });
  });

  route("/api/access/request", async (device, request, response) => {
    const user = await userOf(device);
    const reason = String(request.body.reason ?? "").trim().slice(0, 1500);
    const minutes = Math.min(100000, Math.round(Number(request.body.minutes)) || 0);
    if (!user.verified || !reason || minutes < 1) return response.status(400).json({ error: "form" });
    if (user.status === "pending") return response.json({ ok: true });
    await q(sql`UPDATE ul_users SET status = 'pending', reason = ${reason}, minutes = ${minutes} WHERE device = ${device}`);
    await mail(owner(), `Understand: access request from ${user.email}`, `${user.email}\n\nReason:\n${reason}\n\nVideo duration: ${minutes} min\n\nDecide: ${request.protocol}://${request.get("host")}/admin`).catch(error => console.warn("[Usage] owner mail:", error));
    response.json({ ok: true });
  });

  app.get("/admin", (_request, response) => void response.type("html").send(adminPage));

  route("/admin/data", async (_device, request, response) => {
    if (!isAdmin(request)) return response.status(401).json({ error: "key" });
    const day = Date.parse(today());
    const users = await q(sql`SELECT device, email, verified, status, openAt, bonus, reason, minutes, seenAt FROM ul_users ORDER BY status = 'pending' DESC, seenAt DESC LIMIT 500`);
    const rows = await q(sql`SELECT device, FLOOR(at / 60000) AS m, COUNT(*) AS r, SUM(tokens) AS t FROM ul_calls WHERE at >= ${day} GROUP BY device, m`);
    const [all] = await q(sql`SELECT COUNT(*) AS n, SUM(tokens) AS t, MAX(at) AS last FROM ul_calls`);
    const calls = Object.fromEntries(users.map(user => [user.device, meter(rows.filter(row => row.device === user.device))]));
    const videos = await q(sql`SELECT device, video, day, title, seconds FROM ul_videos ORDER BY createdAt DESC LIMIT 3000`);
    response.json({ users, calls, total: meter(rows), all, videos, today: today() });
  });

  route("/admin/decide", async (_device, request, response) => {
    if (!isAdmin(request)) return response.status(401).json({ error: "key" });
    const { device, action } = request.body;
    const days = Math.max(1, Math.min(365, Math.round(Number(request.body.days)) || 1));
    const openAt = Date.now() + days * 86_400_000;
    const change = { accept: sql`status = 'unlimited'`, reject: sql`status = 'rejected'`, defer: sql`status = 'deferred', openAt = ${openAt}`, extra: sql`status = 'normal', bonus = bonus + 10` }[action as "accept"];
    if (!change) return response.status(400).json({ error: "action" });
    await q(sql`UPDATE ul_users SET ${change} WHERE device = ${String(device)}`);
    const [user] = await q(sql`SELECT email FROM ul_users WHERE device = ${String(device)}`);
    const text = { accept: "Your request was accepted: unlimited access.", reject: "Your request was declined. The daily limit of 20 videos still applies.", defer: `Extended access opens on ${new Date(openAt).toISOString().slice(0, 10)}.`, extra: "You received 10 extra videos." }[action as "accept"];
    if (user?.email) await mail(user.email, "Understand: your request", text).catch(() => undefined);
    response.json({ ok: true });
  });
}
