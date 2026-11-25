/** What a `SingleFlight` asks for, and who is told what came of it. */
export interface SingleFlightOptions<T> {
  fetcher: (signal: AbortSignal) => Promise<T>;
  onData: (data: T) => void;
  onError: (error: unknown) => void;
  /** A request is done and no other was asked for meanwhile. */
  onIdle?: () => void;
}

/**
 * One request at a time. Asked again while one is on its way, it lets that one finish and then runs
 * once more: dropping it instead would mean that, on a link slower than the asking, no answer ever
 * arrives.
 */
export class SingleFlight<T> {
  private controller: AbortController | null = null;
  private again = false;

  constructor(private readonly options: SingleFlightOptions<T>) {}

  get busy(): boolean {
    return this.controller !== null;
  }

  ask(): void {
    if (this.controller !== null) this.again = true;
    else void this.run();
  }

  /** Drop the request on its way, and whatever it answers. It can be asked again afterwards. */
  stop(): void {
    this.controller?.abort();
    this.controller = null;
    this.again = false;
  }

  private async run(): Promise<void> {
    const controller = new AbortController();
    this.controller = controller;
    this.again = false;
    try {
      const data = await this.options.fetcher(controller.signal);
      if (this.controller !== controller) return;
      this.options.onData(data);
    } catch (error) {
      if (this.controller !== controller) return;
      this.options.onError(error);
    }
    if (this.controller !== controller) return; // stopped by what was told
    this.controller = null;
    if (this.again) void this.run();
    else this.options.onIdle?.();
  }
}

/** What a `Poller` fetches, how often, and who is told. */
export interface PollerOptions<T> {
  fetcher: (signal: AbortSignal) => Promise<T>;
  intervalMs: number;
  onData: (data: T) => void;
  onError: (error: unknown) => void;
  /** Polling pauses while the page is hidden (or there is nobody signed in to ask for). */
  isHidden?: () => boolean;
  /** After failures the wait doubles, up to this. */
  maxBackoffMs?: number;
}

const pageHidden = () => typeof document !== "undefined" && document.hidden;

/**
 * Fetches on a schedule: never two requests at once, nothing while the page is hidden, a longer
 * wait after failures, and an immediate fetch when the page comes back or on request (after the one
 * that is on its way, if there is one).
 */
export class Poller<T> {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private running = false;
  private readonly flight: SingleFlight<T>;

  constructor(private readonly options: PollerOptions<T>) {
    this.flight = new SingleFlight<T>({
      fetcher: options.fetcher,
      onData: (data) => {
        this.failures = 0;
        options.onData(data);
      },
      onError: (error) => {
        this.failures += 1;
        options.onError(error);
      },
      onIdle: () => this.schedule(),
    });
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.tick();
  }

  stop(): void {
    this.running = false;
    this.clearTimer();
    this.flight.stop();
  }

  /** Fetch now, or once more when the request on its way is done (and keep the schedule going from here). */
  refresh(): void {
    if (!this.running) return;
    this.clearTimer();
    this.tick();
  }

  /** The page was shown or hidden: show means catch up at once. */
  visibilityChanged(): void {
    const hidden = (this.options.isHidden ?? pageHidden)();
    if (!hidden && this.timer !== null) this.refresh();
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    if (!this.running) return;
    this.clearTimer();
    const { intervalMs, maxBackoffMs = 30_000 } = this.options;
    const wait = Math.min(intervalMs * 2 ** this.failures, Math.max(maxBackoffMs, intervalMs));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, wait);
  }

  private tick(): void {
    if (!this.running) return;
    if ((this.options.isHidden ?? pageHidden)()) {
      if (!this.flight.busy) this.schedule();
      return;
    }
    this.flight.ask();
  }
}
