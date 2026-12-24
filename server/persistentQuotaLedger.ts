import { and, eq, or, sql } from "drizzle-orm";
import { providerCircuits, quotaBuckets, quotaReservations } from "../drizzle/schema";
import { getDb } from "./db";
import {
  type FreeQuotaLimits,
  type QuotaPriority,
  type QuotaRequestKind,
  type QuotaReservation,
  type QuotaReserveOptions,
  QuotaLimitError,
} from "./quotaGovernor";

const MINUTE_MS = 60_000;
const DEFAULT_MAX_QUEUE_WAIT_MS = 65_000;

const sleep = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));

const providerDayKey = (timestamp: number) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(timestamp));
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? "00";
  return `${value("year")}-${value("month")}-${value("day")}`;
};

export const quotaMinuteKey = (timestamp: number) => String(Math.floor(timestamp / MINUTE_MS));
export const quotaDayKey = providerDayKey;

export type DurableQuotaReservation = QuotaReservation & {
  scope: string;
  minuteWindowKey: string;
};

type AdmissionResult = { reservation?: DurableQuotaReservation; waitMs: number };

export type QuotaWindowUsage = { requestCount: number; tokenCount: number };

export const evaluateQuotaAdmission = (
  minute: QuotaWindowUsage,
  day: QuotaWindowUsage,
  tokens: number,
  limits: FreeQuotaLimits
): { type: "admit" | "wait" | "reject"; dimension?: "RPM" | "TPM" | "RPD" | "TPD" } => {
  if (day.requestCount + 1 > limits.rpd) return { type: "reject", dimension: "RPD" };
  if (day.tokenCount + tokens > limits.tpd) return { type: "reject", dimension: "TPD" };
  if (minute.requestCount + 1 > limits.rpm) return { type: "wait", dimension: "RPM" };
  if (minute.tokenCount + tokens > limits.tpm) return { type: "wait", dimension: "TPM" };
  return { type: "admit" };
};

/** The only admission controller permitted to send outbound provider traffic. */
export class PersistentQuotaLedger {
  constructor(
    private readonly scope: string,
    private readonly limits: FreeQuotaLimits,
    private readonly now: () => number = () => Date.now(),
    private readonly wait: (milliseconds: number) => Promise<void> = sleep,
    private readonly maxQueueWaitMs = DEFAULT_MAX_QUEUE_WAIT_MS
  ) {}

  private assertReservationFits(tokens: number) {
    if (tokens > this.limits.tpm || tokens > this.limits.tpd) {
      throw new QuotaLimitError(
        tokens > this.limits.tpd ? "TPD" : "TPM",
        "The requested work is larger than the configured free safety budget."
      );
    }
  }

  private async tryReserve(tokens: number, priority: QuotaPriority, kind: QuotaRequestKind): Promise<AdmissionResult> {
    const db = await getDb();
    if (!db) throw new QuotaLedgerUnavailableError();

    const timestamp = this.now();
    const minuteWindowKey = quotaMinuteKey(timestamp);
    const dayWindowKey = quotaDayKey(timestamp);
    const minuteResetsAt = (Number(minuteWindowKey) + 1) * MINUTE_MS;

    return db.transaction(async tx => {
      await tx
        .insert(quotaBuckets)
        .values([
          { scope: this.scope, windowType: "day", windowKey: dayWindowKey },
          { scope: this.scope, windowType: "minute", windowKey: minuteWindowKey },
        ])
        .onDuplicateKeyUpdate({ set: { scope: this.scope } });
      await tx
        .insert(providerCircuits)
        .values({ scope: this.scope })
        .onDuplicateKeyUpdate({ set: { scope: this.scope } });

      const lockedBuckets = await tx
        .select()
        .from(quotaBuckets)
        .where(
          and(
            eq(quotaBuckets.scope, this.scope),
            or(
              and(eq(quotaBuckets.windowType, "minute"), eq(quotaBuckets.windowKey, minuteWindowKey)),
              and(eq(quotaBuckets.windowType, "day"), eq(quotaBuckets.windowKey, dayWindowKey))
            )
          )
        )
        .for("update");
      const [circuit] = await tx
        .select()
        .from(providerCircuits)
        .where(eq(providerCircuits.scope, this.scope))
        .for("update");
      const minute = lockedBuckets.find(bucket => bucket.windowType === "minute");
      const day = lockedBuckets.find(bucket => bucket.windowType === "day");
      if (!minute || !day || !circuit) throw new QuotaLedgerUnavailableError();

      const blockedUntil = circuit.blockedUntil?.getTime() ?? 0;
      if (blockedUntil > timestamp) return { waitMs: Math.max(250, blockedUntil - timestamp) };
      const decision = evaluateQuotaAdmission(minute, day, tokens, this.limits);
      if (decision.type === "reject") {
        throw new QuotaLimitError(
          decision.dimension ?? "RPD",
          decision.dimension === "RPD"
            ? "The free translation budget is reserved for today. Please try again after the daily reset."
            : "The free token budget is reserved for today. Please try again after the daily reset."
        );
      }
      if (decision.type === "wait") {
        return { waitMs: Math.max(250, minuteResetsAt - timestamp + 100) };
      }

      const id = crypto.randomUUID();
      await tx
        .update(quotaBuckets)
        .set({
          requestCount: sql`${quotaBuckets.requestCount} + 1`,
          tokenCount: sql`${quotaBuckets.tokenCount} + ${tokens}`,
        })
        .where(or(eq(quotaBuckets.id, minute.id), eq(quotaBuckets.id, day.id)));
      await tx.insert(quotaReservations).values({
        id,
        scope: this.scope,
        minuteWindowKey,
        dayWindowKey,
        reservedTokens: tokens,
        priority,
        kind,
      });
      return {
        waitMs: 0,
        reservation: { id, tokens, priority, kind, day: dayWindowKey, scope: this.scope, minuteWindowKey },
      };
    });
  }

  async reserveAtomic(estimatedTotalTokens: number, options: QuotaReserveOptions = {}): Promise<DurableQuotaReservation> {
    const tokens = Math.max(1, Math.ceil(estimatedTotalTokens));
    const priority = options.priority ?? "interactive";
    const kind = options.kind ?? "video";
    this.assertReservationFits(tokens);
    let waitedMs = 0;
    for (;;) {
      const result = await this.tryReserve(tokens, priority, kind);
      if (result.reservation) return result.reservation;
      if (waitedMs + result.waitMs > this.maxQueueWaitMs) {
        throw new QuotaLimitError("RPM", "The translation queue is taking longer than expected. Please retry in a moment.");
      }
      waitedMs += result.waitMs;
      await this.wait(result.waitMs);
    }
  }

  async settle(reservation: DurableQuotaReservation, actualTotalTokens?: number): Promise<void> {
    if (!actualTotalTokens || !Number.isFinite(actualTotalTokens)) return;
    const settledTokens = Math.max(1, Math.min(reservation.tokens, Math.ceil(actualTotalTokens)));
    if (settledTokens >= reservation.tokens) return;
    const db = await getDb();
    if (!db) throw new QuotaLedgerUnavailableError();

    await db.transaction(async tx => {
      const [stored] = await tx.select().from(quotaReservations).where(eq(quotaReservations.id, reservation.id)).for("update");
      if (!stored || stored.status !== "reserved") return;
      const refunded = stored.reservedTokens - settledTokens;
      if (refunded <= 0) return;
      await tx
        .update(quotaBuckets)
        .set({ tokenCount: sql`GREATEST(0, ${quotaBuckets.tokenCount} - ${refunded})` })
        .where(
          and(
            eq(quotaBuckets.scope, stored.scope),
            or(
              and(eq(quotaBuckets.windowType, "minute"), eq(quotaBuckets.windowKey, stored.minuteWindowKey)),
              and(eq(quotaBuckets.windowType, "day"), eq(quotaBuckets.windowKey, stored.dayWindowKey))
            )
          )
        );
      await tx
        .update(quotaReservations)
        .set({ actualTokens: settledTokens, status: "settled", finalizedAt: new Date() })
        .where(eq(quotaReservations.id, reservation.id));
    });
  }

  async release(reservation: DurableQuotaReservation): Promise<void> {
    const db = await getDb();
    if (!db) throw new QuotaLedgerUnavailableError();
    await db.transaction(async tx => {
      const [stored] = await tx.select().from(quotaReservations).where(eq(quotaReservations.id, reservation.id)).for("update");
      if (!stored || stored.status !== "reserved") return;
      await tx
        .update(quotaBuckets)
        .set({
          requestCount: sql`GREATEST(0, ${quotaBuckets.requestCount} - 1)`,
          tokenCount: sql`GREATEST(0, ${quotaBuckets.tokenCount} - ${stored.reservedTokens})`,
        })
        .where(
          and(
            eq(quotaBuckets.scope, stored.scope),
            or(
              and(eq(quotaBuckets.windowType, "minute"), eq(quotaBuckets.windowKey, stored.minuteWindowKey)),
              and(eq(quotaBuckets.windowType, "day"), eq(quotaBuckets.windowKey, stored.dayWindowKey))
            )
          )
        );
      await tx
        .update(quotaReservations)
        .set({ status: "released", finalizedAt: new Date() })
        .where(eq(quotaReservations.id, reservation.id));
    });
  }

  async openCircuit(retryAfterMs: number): Promise<void> {
    const db = await getDb();
    if (!db) throw new QuotaLedgerUnavailableError();
    const candidate = new Date(this.now() + Math.max(1_000, retryAfterMs));
    await db.transaction(async tx => {
      await tx
        .insert(providerCircuits)
        .values({ scope: this.scope, blockedUntil: candidate })
        .onDuplicateKeyUpdate({ set: { scope: this.scope } });
      const [circuit] = await tx.select().from(providerCircuits).where(eq(providerCircuits.scope, this.scope)).for("update");
      if (!circuit) throw new QuotaLedgerUnavailableError();
      if (candidate.getTime() > (circuit.blockedUntil?.getTime() ?? 0)) {
        await tx.update(providerCircuits).set({ blockedUntil: candidate }).where(eq(providerCircuits.scope, this.scope));
      }
    });
  }
}

/** Fails closed: the caller must not send a provider request when the ledger is unavailable. */
export class QuotaLedgerUnavailableError extends Error {
  constructor() {
    super("The shared free-tier quota ledger is unavailable, so no provider request was sent.");
    this.name = "QuotaLedgerUnavailableError";
  }
}
