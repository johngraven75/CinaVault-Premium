// Shared async helpers for AI work: every AI call must complete, fail fast
// with a clear error, or be cancellable — never hang forever and never block
// the UI thread in a tight loop.

/** Error raised when an operation exceeds its time budget. */
export class TimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(timeoutMs: number, message?: string) {
    super(message ?? `Timed out after ${timeoutMs} ms`);
    this.name = "TimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Races `promise` against a timer. On timeout rejects with `TimeoutError`
 * carrying `message`. The underlying promise is NOT cancelled (JS cannot
 * cancel an arbitrary promise) — callers that support cancellation should
 * also check a stop flag / AbortSignal.
 */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message?: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(timeoutMs, message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/** Lets the UI thread breathe between items in a loop (next animation frame, else a zero-delay timer). */
export function yieldToUI(): Promise<void> {
  if (typeof requestAnimationFrame === "function") {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
