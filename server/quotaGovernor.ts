export type FreeQuotaLimits = {
  rpm: number;
  tpm: number;
  rpd: number;
  tpd: number;
};

export type QuotaPriority = "interactive" | "background";
export type QuotaRequestKind = "video" | "token-count" | "retry" | "text";

export type QuotaReserveOptions = {
  priority?: QuotaPriority;
  kind?: QuotaRequestKind;
};

export type QuotaReservation = {
  id: string;
  tokens: number;
  priority: QuotaPriority;
  kind: QuotaRequestKind;
  day: string;
};

export type QuotaStatus = FreeQuotaLimits & {
  minuteRequests: number;
  minuteTokens: number;
  dayRequests: number;
  dayTokens: number;
  remainingRequestsToday: number;
  remainingTokensToday: number;
};

type UsageEvent = {
  id: string;
  at: number;
  tokens: number;
};

type ReservationAttempt = {
  waitMs: number;
  reservation?: QuotaReservation;
};

export class QuotaLimitError extends Error {
  constructor(
    public readonly dimension: "RPM" | "TPM" | "RPD" | "TPD",
    message: string
  ) {
    super(message);
    this.name = "QuotaLimitError";
  }
}

const MINUTE_MS = 60_000;
const DEFAULT_MAX_QUEUE_WAIT_MS = 65_000;
const BACKGROUND_YIELD_MS = 250;

const sleep = (ms: number) =>
  new Promise<void>(resolve => setTimeout(resolve, ms));

const pacificDayKey = (timestamp: number) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(timestamp));

  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find(part => part.type === type)?.value ?? "00";

  return `${value("year")}-${value("month")}-${value("day")}`;
};

const sum = (events: UsageEvent[]) =>
  events.reduce((total, event) => total + event.tokens, 0);

/**
 * In-process, fail-closed protection for the no-cost path. Every external API
 * call reserves a request slot and conservative tokens before it starts. A
 * reservation is only released when a request is known not to have been sent.
 */
export class FreeQuotaGovernor {
  private events: UsageEvent[] = [];
  private currentDay = pacificDayKey(Date.now());
  private dayRequests = 0;
  private dayTokens = 0;
  private serial: Promise<void> = Promise.resolve();
  private reservationSequence = 0;
  private interactiveWaiters = 0;

  constructor(
    private readonly limits: FreeQuotaLimits,
    private readonly now: () => number = () => Date.now(),
    private readonly wait: (ms: number) => Promise<void> = sleep,
    private readonly maxQueueWaitMs = DEFAULT_MAX_QUEUE_WAIT_MS
  ) {}

  private async exclusive<T>(task: () => T | Promise<T>): Promise<T> {
    const previous = this.serial;
    let release: (() => void) | undefined;
    this.serial = new Promise<void>(resolve => {
      release = resolve;
    });

    await previous;
    try {
      return await task();
    } finally {
      release?.();
    }
  }

  private resetDayIfNeeded(timestamp: number) {
    const day = pacificDayKey(timestamp);
    if (day !== this.currentDay) {
      this.currentDay = day;
      this.dayRequests = 0;
      this.dayTokens = 0;
    }
  }

  private trimMinute(timestamp: number) {
    this.events = this.events.filter(event => timestamp - event.at < MINUTE_MS);
  }

  /** Atomically reserves the conservative budget for one outbound API call. */
  async reserveAtomic(
    estimatedTotalTokens: number,
    options: QuotaReserveOptions = {}
  ): Promise<QuotaReservation> {
    const tokens = Math.max(1, Math.ceil(estimatedTotalTokens));
    const priority = options.priority ?? "interactive";
    const kind = options.kind ?? "video";
    let waitedMs = 0;

    if (tokens > this.limits.tpm || tokens > this.limits.tpd) {
      throw new QuotaLimitError(
        tokens > this.limits.tpd ? "TPD" : "TPM",
        "The requested work is larger than the configured free safety budget."
      );
    }

    if (priority === "interactive") {
      await this.exclusive(() => {
        this.interactiveWaiters += 1;
      });
    }

    try {
      for (;;) {
        const result = await this.exclusive<ReservationAttempt>(() => {
        const timestamp = this.now();
        this.resetDayIfNeeded(timestamp);
        this.trimMinute(timestamp);

        if (this.dayRequests + 1 > this.limits.rpd) {
          throw new QuotaLimitError(
            "RPD",
            "The free translation budget is reserved for today. Please try again after the daily reset."
          );
        }
        if (this.dayTokens + tokens > this.limits.tpd) {
          throw new QuotaLimitError(
            "TPD",
            "The free token budget is reserved for today. Please try again after the daily reset."
          );
        }

        const minuteRequests = this.events.length;
        const minuteTokens = sum(this.events);
        const nextExitsAt = this.events[0]?.at
          ? this.events[0].at + MINUTE_MS - timestamp + 100
          : 0;

        if (priority === "background" && this.interactiveWaiters > 0) {
          return { waitMs: BACKGROUND_YIELD_MS };
        }

        if (minuteRequests + 1 > this.limits.rpm || minuteTokens + tokens > this.limits.tpm) {
          return { waitMs: Math.max(100, nextExitsAt) };
        }

        const id = `${timestamp}:${++this.reservationSequence}`;
        this.events.push({ id, at: timestamp, tokens });
        this.dayRequests += 1;
        this.dayTokens += tokens;
        return {
          waitMs: 0,
          reservation: { id, tokens, priority, kind, day: this.currentDay },
        };
        });

        if (result.waitMs === 0 && result.reservation) return result.reservation;
        if (waitedMs + result.waitMs > this.maxQueueWaitMs) {
          throw new QuotaLimitError(
            "RPM",
            "The translation queue is taking longer than expected. Please retry in a moment."
          );
        }
        waitedMs += result.waitMs;
        await this.wait(result.waitMs);
      }
    } finally {
      if (priority === "interactive") {
        await this.exclusive(() => {
          this.interactiveWaiters = Math.max(0, this.interactiveWaiters - 1);
        });
      }
    }
  }

  /** Backward-compatible reservation for callers that do not need a handle. */
  async reserve(estimatedTotalTokens: number, options: QuotaReserveOptions = {}): Promise<void> {
    await this.reserveAtomic(estimatedTotalTokens, options);
  }

  /**
   * Lowers a conservative reservation after a successful response. It never
   * increases a reservation, so an underestimated response cannot bypass a limit.
   */
  async settle(reservation: QuotaReservation, actualTotalTokens?: number): Promise<void> {
    if (!actualTotalTokens || !Number.isFinite(actualTotalTokens)) return;
    const settledTokens = Math.max(1, Math.min(reservation.tokens, Math.ceil(actualTotalTokens)));
    if (settledTokens >= reservation.tokens) return;

    await this.exclusive(() => {
      const event = this.events.find(item => item.id === reservation.id);
      if (!event) return;
      const refunded = event.tokens - settledTokens;
      event.tokens = settledTokens;
      if (reservation.day === this.currentDay) {
        this.dayTokens = Math.max(0, this.dayTokens - refunded);
      }
    });
  }

  /** Only use when a request is known not to have reached the provider. */
  async release(reservation: QuotaReservation): Promise<void> {
    await this.exclusive(() => {
      const index = this.events.findIndex(item => item.id === reservation.id);
      if (index < 0) return;
      const [event] = this.events.splice(index, 1);
      if (reservation.day === this.currentDay) {
        this.dayRequests = Math.max(0, this.dayRequests - 1);
        this.dayTokens = Math.max(0, this.dayTokens - event.tokens);
      }
    });
  }

  async status(): Promise<QuotaStatus> {
    return this.exclusive(() => {
      const timestamp = this.now();
      this.resetDayIfNeeded(timestamp);
      this.trimMinute(timestamp);
      const minuteTokens = sum(this.events);
      return {
        ...this.limits,
        minuteRequests: this.events.length,
        minuteTokens,
        dayRequests: this.dayRequests,
        dayTokens: this.dayTokens,
        remainingRequestsToday: Math.max(0, this.limits.rpd - this.dayRequests),
        remainingTokensToday: Math.max(0, this.limits.tpd - this.dayTokens),
      };
    });
  }
}

const positiveInteger = (name: string, fallback: number) => {
  const parsed = Number(process.env[name]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

/** Defaults are deliberately conservative and never activate paid modes. */
export const freeQuotaGovernor = new FreeQuotaGovernor({
  rpm: positiveInteger("FREE_TRANSLATION_RPM", 1),
  tpm: positiveInteger("FREE_TRANSLATION_TPM", 12_000),
  rpd: positiveInteger("FREE_TRANSLATION_RPD", 12),
  tpd: positiveInteger("FREE_TRANSLATION_TPD", 120_000),
});

export const estimateTranslationTokens = (text: string) =>
  Math.max(350, Math.ceil(text.length / 2));
