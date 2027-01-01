import type { Logger } from 'homebridge';
import type { VerisureInstallation } from 'verisure';

import {
  armStateOperation,
  climatesOperation,
  doorlocksOperation,
  doorWindowsOperation,
  overviewOperation,
  smartplugsOperation,
} from './operations';
import {
  OVERVIEW_CACHE_TTL_MS,
  RATE_LIMIT_BACKOFF_MS,
  SPLIT_MODE_RETRY_MAX_MS,
  SPLIT_MODE_RETRY_MS,
} from './settings';
import type { Overview } from './types';
import { isGraphqlException, isRateLimited, isUnauthorized } from './types';

export type OverviewSubscriber = (overview: Overview) => void;

const FIELDS = ['armState', 'climates', 'doorWindows', 'smartplugs', 'doorlocks'] as const;

/**
 * Fetches and caches a single installation's overview, and drives the
 * scheduled poll tick that pushes fresh values to every accessory on that
 * installation.
 *
 * Centralizing this - instead of every accessory polling the API on its own
 * timer - is what keeps an installation with many accessories from making
 * many times the necessary number of requests per poll interval (a
 * significant contributor to the account rate-limit lockouts reported in
 * issues #173, #181, #168).
 */
export class OverviewPoller {
  /** Last known value per device type, and when Verisure reported it. */
  private readonly known = new Map<keyof Overview, { value: unknown; time: number }>();

  private fetchedAt = 0;

  private pending?: Promise<void>;

  /** Bumped on every change, to recognize answers that predate it. */
  private generation = 0;

  private splitUntil = 0;

  private splitRetryMs = SPLIT_MODE_RETRY_MS;

  private timer?: ReturnType<typeof setInterval>;

  private rateLimitedUntil = 0;

  private readonly maxStaleMs: number;

  private readonly subscribers = new Set<OverviewSubscriber>();

  constructor(
    private readonly installation: VerisureInstallation,
    private readonly log: Logger,
    private readonly pollIntervalMs: number,
    maxStaleMs = 10 * 60 * 1000
  ) {
    // With infrequent polling, a state must at least survive until the next poll.
    this.maxStaleMs = Math.max(maxStaleMs, pollIntervalMs * 2);
  }

  subscribe(subscriber: OverviewSubscriber): void {
    this.subscribers.add(subscriber);
  }

  unsubscribe(subscriber: OverviewSubscriber): void {
    this.subscribers.delete(subscriber);
  }

  /** Starts the recurring poll tick. Callers that already have a fresh
   * overview (from discovery) should push it to accessories themselves
   * first - this deliberately doesn't fetch immediately, to avoid a
   * redundant back-to-back request on startup. */
  start(): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      this.tick();
    }, this.pollIntervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** A reasonably fresh overview, waiting for Verisure if needed. */
  async getOverview(): Promise<Overview> {
    if (!this.isFresh()) {
      await this.fetch();
    }
    return this.lastKnown();
  }

  /** Used by accessories to answer HomeKit. Returns the last known state
   * right away and refreshes it in the background, since Verisure can take
   * longer to answer than HomeKit is prepared to wait. Only waits when
   * there's no last known `field`, or it's too old to be shown. */
  async readOverview(field: keyof Overview): Promise<Overview> {
    const isKnown = this.isUsable(field);
    if (!isKnown || !this.isFresh()) {
      const refresh = this.fetch();
      if (!isKnown) {
        await refresh;
      } else {
        refresh.catch(() => { /* Already logged, and we have an answer. */ });
      }
    }
    return this.lastKnown();
  }

  /** Call this right after a change (arm, lock, plug toggle) succeeds.
   * HomeKit controllers commonly re-read a characteristic right after
   * writing it, and an overview from just before the change would undo it
   * and leave e.g. the Home app's "Disarming..." spinner stuck.
   *
   * `update` applies the confirmed change to the last known state. Without
   * it, or if nothing is known yet, the next read waits for a fresh one. */
  applyChange<K extends keyof Overview>(field: K, update?: (current: Overview[K]) => Overview[K]): void {
    if (update && this.isUsable(field)) {
      this.known.set(field, { value: update(this.lastKnown()[field]), time: Date.now() });
    } else {
      this.known.delete(field);
    }
    this.generation += 1;
    this.pending = undefined;
    this.fetchedAt = 0;
  }

  private isFresh(): boolean {
    return Date.now() - this.fetchedAt < OVERVIEW_CACHE_TTL_MS;
  }

  private isUsable(field: keyof Overview): boolean {
    const entry = this.known.get(field);
    return entry !== undefined && Date.now() - entry.time < this.maxStaleMs;
  }

  private lastKnown(): Overview {
    return Object.fromEntries(FIELDS
      .filter((field) => this.isUsable(field))
      .map((field) => [field, this.known.get(field)?.value ?? undefined]));
  }

  private tick(): void {
    this.fetch().catch(() => { /* Already logged. */ });
  }

  /** Fetches from Verisure, sharing a request that's already on its way. */
  private fetch(): Promise<void> {
    if (Date.now() < this.rateLimitedUntil) {
      return Promise.reject(new Error('Paused, since Verisure is rate-limiting this account'));
    }
    if (!this.pending) {
      const pending = this.refresh().finally(() => {
        if (this.pending === pending) {
          this.pending = undefined;
        }
      });
      this.pending = pending;
    }
    return this.pending;
  }

  private async refresh(): Promise<void> {
    const { generation } = this;
    let overview: Overview;
    try {
      overview = Date.now() < this.splitUntil ? await this.fetchSplit() : await this.fetchCombined();
    } catch (error) {
      // Deliberately don't notify subscribers: accessories keep reporting
      // their last known state instead of appearing to go missing (#137).
      this.reportFailure(error);
      throw error;
    }

    if (generation !== this.generation) {
      return; // Something was changed meanwhile, so this may be outdated.
    }
    const now = Date.now();
    this.fetchedAt = now;
    FIELDS.filter((field) => field in overview)
      .forEach((field) => this.known.set(field, { value: overview[field], time: now }));
    this.notify(this.lastKnown());
  }

  private notify(overview: Overview): void {
    this.subscribers.forEach((subscriber) => {
      try {
        subscriber(overview);
      } catch (error) {
        // A single accessory choking on this overview (e.g. an unexpected
        // enum value) must not stop every other accessory on this
        // installation from being updated.
        this.log.debug(`${this.installation.config.alias}: A subscriber failed to process the latest overview: ${(error as Error).message}`);
      }
    });
  }

  private reportFailure(error: unknown): void {
    const { alias } = this.installation.config;
    if (isRateLimited(error)) {
      this.rateLimitedUntil = Date.now() + RATE_LIMIT_BACKOFF_MS;
      this.log.warn(`${alias}: Verisure is rate-limiting this account. Pausing polling for ${Math.round(RATE_LIMIT_BACKOFF_MS / 60000)} minutes.`);
    } else if (isUnauthorized(error)) {
      this.log.error(`${alias}: Verisure rejected our credentials (401). If you use "cookies" for MFA, they've likely expired - run "npx homebridge-verisure@latest" to get fresh ones.`);
    } else {
      this.log.warn(`${alias}: Failed to poll for updates: ${(error as Error).message}`);
    }
  }

  private async fetchCombined(): Promise<Overview> {
    try {
      const { installation } = await this.installation.client<{ installation: Overview }>(overviewOperation);
      this.splitRetryMs = SPLIT_MODE_RETRY_MS;
      return Object.fromEntries(FIELDS.map((field) => [field, installation[field]]));
    } catch (error) {
      if (!isGraphqlException(error) || isRateLimited(error)) {
        throw error;
      }
      this.log.warn(`${this.installation.config.alias}: The combined overview query failed (${error.message}). Fetching each device type separately for the next ${Math.round(this.splitRetryMs / 60000)} minutes.`);
      this.splitUntil = Date.now() + this.splitRetryMs;
      this.splitRetryMs = Math.min(this.splitRetryMs * 2, SPLIT_MODE_RETRY_MAX_MS);
      return this.fetchSplit();
    }
  }

  /** Leaves out device types that couldn't be fetched, so that their last
   * known state is kept. */
  private async fetchSplit(): Promise<Overview> {
    const operations = {
      armState: armStateOperation,
      climates: climatesOperation,
      doorWindows: doorWindowsOperation,
      smartplugs: smartplugsOperation,
      doorlocks: doorlocksOperation,
    };
    const results = await Promise.allSettled(FIELDS
      .map((field) => this.installation.client<{ installation: Overview }>(operations[field])));

    const failures = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
    const blocking = failures.find((error) => isRateLimited(error) || isUnauthorized(error));
    if (blocking || failures.length === FIELDS.length) {
      throw blocking ?? failures[0];
    }

    const overview: Record<string, unknown> = {};
    results.forEach((result, index) => {
      const field = FIELDS[index];
      if (result.status === 'fulfilled') {
        overview[field] = result.value?.installation?.[field];
      } else {
        this.log.warn(`${this.installation.config.alias}: Could not fetch "${field}" for this installation: ${(result.reason as Error)?.message ?? result.reason}. Keeping the last known state for now.`);
      }
    });
    return overview;
  }
}
