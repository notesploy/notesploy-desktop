// Whether Notesploy can be reached. The operating system's own answer is only a hint: it can say
// "online" on a network without internet. So one failed request is enough to go offline, and only
// a real answer from Notesploy ends it.

export interface ConnectionDeps {
  /** Resolves true when Notesploy itself answered in time. */
  probe(limitMs: number, signal: AbortSignal): Promise<boolean>;
  onChange(online: boolean): void;
  /** Still no answer. When the next try is, nextTryAt() says. */
  onRetryPlanned?(): void;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  random(): number;
  now(): number;
}

const FIRST_RETRY_MS = 3_000;
const LONGEST_RETRY_MS = 60_000;
// Losing the connection again this soon means it is not really back: some requests get through
// and others do not. The waits then go on growing instead of starting over.
const STEADY_AFTER_MS = 60_000;
// The first probe decides whether the pages come from the copy, so it must be quick. Once they do,
// waiting costs nothing, and on a slow network a short limit would never let the app back online.
export const QUICK_PROBE_MS = 6_000;
export const PATIENT_PROBE_MS = 20_000;
// How much longer than the last answer the next one may take before it counts as none.
const SLACK = 2;

export function createConnection(deps: ConnectionDeps) {
  let online = true;
  // True once a probe has failed too. Until then the loss may be one dropped request.
  let confirmed = false;
  let attempt = 0;
  let onlineSince = -Infinity;
  let timer: unknown;
  let nextTryAt: number | undefined;
  let probing: { stop(): void; done: Promise<void> } | undefined;
  let doubting: Promise<void> | undefined;
  let stopped = false;
  // The quick limit on this network. Where every answer takes long, a slow one means nothing.
  let quickMs = QUICK_PROBE_MS;

  async function ask(limitMs: number, signal: AbortSignal): Promise<boolean> {
    const asked = deps.now();
    const reached = await deps.probe(limitMs, signal).catch(() => false);
    if (reached) {
      const usual = SLACK * (deps.now() - asked);
      quickMs = Math.min(PATIENT_PROBE_MS, Math.max(QUICK_PROBE_MS, usual));
    }
    return reached;
  }

  function stopTimer() {
    if (timer !== undefined) deps.clearTimeout(timer);
    timer = undefined;
    nextTryAt = undefined;
  }

  function schedule() {
    stopTimer();
    const base = Math.min(FIRST_RETRY_MS * 2 ** attempt, LONGEST_RETRY_MS);
    attempt++;
    // Spread out, so every computer does not come back in the same second after an outage.
    const delay = base * (0.8 + deps.random() * 0.4);
    timer = deps.setTimeout(() => {
      timer = undefined;
      nextTryAt = undefined;
      void check();
    }, delay);
    nextTryAt = deps.now() + delay;
    deps.onRetryPlanned?.();
  }

  function probe() {
    const controller = new AbortController();
    const limit = confirmed ? PATIENT_PROBE_MS : quickMs;
    const own = {
      stop: () => controller.abort(),
      done: ask(limit, controller.signal).then(
        (reached): Promise<void> | void => {
          // Another one has taken its place.
          if (probing !== own) return probing?.done;
          probing = undefined;
          if (online || stopped) return;
          if (!reached) {
            confirmed = true;
            schedule();
            return;
          }
          stopTimer();
          online = true;
          confirmed = false;
          onlineSince = deps.now();
          deps.onChange(true);
        },
      ),
    };
    return own;
  }

  /** Probes now. Calls made meanwhile share the same probe. */
  function check(): Promise<void> {
    if (online) return Promise.resolve();
    probing ??= probe();
    return probing.done;
  }

  /** A request failed, or the system says the network is gone. */
  function lost(): void {
    if (!online) return;
    online = false;
    confirmed = false;
    deps.onChange(false);
    if (deps.now() - onlineSince < STEADY_AFTER_MS) {
      schedule();
    } else {
      attempt = 0;
      void check();
    }
  }

  return {
    isOnline: () => online,
    isConfirmedOffline: () => !online && confirmed,
    /** Undefined while online, and while a try is going on. */
    nextTryAt: () => (online || probing ? undefined : nextTryAt),
    check,
    lost,

    /**
     * There is reason to believe that the network is back, or somebody is waiting. Starts over with
     * short waits, and with a new probe: one sent into the dead network would hold this one up.
     */
    hint(): Promise<void> {
      if (online) return Promise.resolve();
      attempt = 0;
      const old = probing;
      probing = undefined;
      const done = check();
      old?.stop();
      return done;
    },

    /**
     * One request got no useful answer. That may be this one page's fault, so Notesploy is asked
     * first, and only silence there counts as a lost connection.
     */
    doubt(): Promise<void> {
      if (!online) return Promise.resolve();
      doubting ??= ask(quickMs, new AbortController().signal).then(
        (reached) => {
          doubting = undefined;
          if (!reached && !stopped) lost();
        },
      );
      return doubting;
    },

    stop(): void {
      stopped = true;
      stopTimer();
    },
  };
}

export type Connection = ReturnType<typeof createConnection>;
