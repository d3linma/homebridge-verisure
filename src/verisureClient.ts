import type { Logger } from 'homebridge';
import Verisure from 'verisure';
import type { RequestOptions, VerisureResponse } from 'verisure';
import { GraphqlError, HttpError } from 'verisure/errors';

import { CHANGE_REQUEST_TIMEOUT_MS, REQUEST_TIMEOUT_MS } from './settings';
import type { VerisureError } from './types';

const HOSTS = ['automation01.verisure.com', 'automation02.verisure.com'];

/** Failures where the request can't have reached Verisure, so even a change
 * (arm, lock, ...) is safe to send to the other server. */
const NOT_DELIVERED = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'];

const shortName = (host: string): string => host.split('.')[0];

const isServerError = (error: VerisureError): boolean => (error.response?.status ?? 0) > 499
  || (error.errors ?? []).some((entry) => (entry?.data?.status ?? 0) > 499);

/** Reading something twice is harmless, changing something twice may not be. */
const isReadOnly = ({ method, data }: RequestOptions): boolean => method === 'get'
  || /^\s*query\b/.test(String((data as { query?: string } | undefined)?.query ?? ''));

/**
 * The `verisure` client with sturdier switching between Verisure's two
 * servers. The original
 *  - only switches when a server answers with an error, not when it's
 *    unreachable or never answers, and
 *  - toggles one shared `host` for all requests, so parallel requests that
 *    fail together undo each other's switch and some end up retrying on the
 *    very server that just failed.
 *
 * Here each request picks its own fallback, and the server that last worked
 * is tried first by the next one.
 */
export class VerisureClient extends Verisure {
  private refreshing?: Promise<void>;

  constructor(private readonly log: Logger, email?: string, password?: string, cookies?: string[]) {
    super(email, password, cookies);
  }

  async makeRequest(options: RequestOptions): Promise<VerisureResponse> {
    try {
      return await this.requestWithFailover(options);
    } catch (error) {
      if (options.url !== '/graphql' || (error as VerisureError).response?.status !== 401) {
        throw error;
      }
      // Cookie expired. Requests failing together share a single refresh.
      this.refreshing ??= this.refreshCookies().finally(() => {
        this.refreshing = undefined;
      });
      await this.refreshing;
      return this.requestWithFailover(options);
    }
  }

  private async requestWithFailover(options: RequestOptions): Promise<VerisureResponse> {
    const first = this.host;
    try {
      return await this.requestFrom(first, options);
    } catch (error) {
      if (!this.shouldTryOtherServer(error as VerisureError, options)) {
        throw error;
      }
      const second = HOSTS.find((host) => host !== first) as string;
      this.log.debug(`${shortName(first)} failed (${(error as Error).message}), trying ${shortName(second)}.`);
      try {
        const response = await this.requestFrom(second, options);
        this.host = second;
        return response;
      } catch (secondError) {
        // A definite answer, e.g. expired cookies or rate limiting, says more
        // than the first server being down. Otherwise report the first error.
        throw this.shouldTryOtherServer(secondError as VerisureError, options) ? error : secondError;
      }
    }
  }

  private shouldTryOtherServer(error: VerisureError, options: RequestOptions): boolean {
    if (error.isRateLimited) {
      return false;
    }
    if (error.response || error.errors) {
      return isServerError(error);
    }
    return isReadOnly(options) || NOT_DELIVERED.includes(error.code ?? '');
  }

  private async requestFrom(host: string, options: RequestOptions): Promise<VerisureResponse> {
    const headers: Record<string, string> = { 'User-Agent': 'node-verisure', accept: 'application/json' };
    if (this.cookies?.length) {
      headers.Cookie = this.cookies.join(';');
    }
    if (options.auth) {
      const { username, password } = options.auth;
      headers.Authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    }
    if (options.data !== undefined) {
      headers['content-type'] = 'application/json';
    }

    const timeout = isReadOnly(options) ? REQUEST_TIMEOUT_MS : CHANGE_REQUEST_TIMEOUT_MS;
    let response: Response;
    let text: string;
    try {
      response = await fetch(`https://${host}${options.url}`, {
        method: options.method,
        headers,
        body: options.data === undefined ? undefined : JSON.stringify(options.data),
        signal: AbortSignal.timeout(timeout),
      });
      text = await response.text();
    } catch (error) {
      throw this.describeNetworkError(error as Error, host, timeout);
    }

    let data: any;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = text;
    }

    if (!response.ok) {
      throw new HttpError(response.status, data);
    }
    if (data?.errors) {
      const error: VerisureError = new GraphqlError(data.errors);
      const [{ message, data: details = {} }] = error.errors?.length ? error.errors : [{}];
      const reason = [details.status, details.errorCode, details.errorMessage ?? message].filter(Boolean).join(' ');
      error.message += reason ? `: ${reason}` : '';
      throw error;
    }
    return { data, headers: response.headers, status: response.status };
  }

  /** fetch() hides the actual reason (DNS, refused connection, ...) in
   * `cause`, which in turn can be several errors when a host has more than
   * one address. */
  private describeNetworkError(error: Error, host: string, timeout: number): VerisureError {
    if (error.name === 'TimeoutError') {
      return new Error(`No response from ${shortName(host)} within ${timeout / 1000} seconds`);
    }
    const cause = error.cause as (NodeJS.ErrnoException & { errors?: NodeJS.ErrnoException[] }) | undefined;
    const code = cause?.code ?? cause?.errors?.[0]?.code;
    const described: VerisureError = new Error(`Could not reach ${shortName(host)}: ${code ?? (cause?.message || error.message)}`);
    described.code = code;
    return described;
  }
}
