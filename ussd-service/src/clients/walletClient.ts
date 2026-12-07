/** Base class for everything this client throws, so callers can catch them all at once. */
export class WalletError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'WalletError';
  }
}

/**
 * The wallet refused the request (any 4xx): bad input, unknown account, insufficient funds,
 * a reference conflict. Retrying the same request will not help.
 */
export class WalletRequestError extends WalletError {
  readonly status: number;
  /** The wallet's machine-readable error code, for example `insufficient_funds`. */
  readonly code: string | undefined;
  /** The parsed JSON body, or the raw text when the body was not JSON. */
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    super(messageFrom(body) ?? `The wallet answered with status ${status}.`);
    this.name = 'WalletRequestError';
    this.status = status;
    this.code = codeFrom(body);
    this.body = body;
  }
}

/**
 * The wallet answered, but not with a usable success: a 5xx, a redirect, or a success that
 * is not JSON. The request may or may not have been processed.
 */
export class WalletServerError extends WalletError {
  /** The HTTP status, or undefined when a success response had the wrong format. */
  readonly status: number | undefined;
  readonly body: unknown;

  constructor(message: string, status: number | undefined, body: unknown) {
    super(message);
    this.name = 'WalletServerError';
    this.status = status;
    this.body = body;
  }
}

/** The wallet could not be reached at all (for example, connection refused). */
export class WalletNetworkError extends WalletError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'WalletNetworkError';
  }
}

/**
 * The wallet did not answer in time. Unlike a refused connection, the request may already
 * have been processed, so a retry must use the same idempotency key.
 */
export class WalletTimeoutError extends WalletNetworkError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'WalletTimeoutError';
  }
}

export interface WalletClientOptions {
  /** For example `http://localhost:8000`, without a trailing slash. */
  baseUrl: string;
  serviceToken: string;
  /** How long to wait for the wallet before giving up. Defaults to 5 seconds. */
  timeoutMs?: number;
}

export interface WalletRequestOptions {
  body?: unknown;
  /** Extra headers, for example `Idempotency-Key`. They cannot replace the bearer token. */
  headers?: Record<string, string>;
}

export interface WalletAccount {
  id: string;
  /** The phone number the account belongs to. */
  ownerRef: string;
  currency: string;
  /** The balance in kobo. Always a whole number. */
  balanceMinor: number;
}

export interface WalletTransferInput {
  /** Id (UUID) of the account to debit. */
  from: string;
  /** Id (UUID) of the account to credit. */
  to: string;
  /** Amount in kobo: a positive whole number. */
  amount: number;
  /** Unique per transfer. Also sent as the Idempotency-Key header. */
  reference: string;
}

export interface WalletTransfer {
  id: string;
  reference: string;
  type: string;
  status: string;
  fromAccountId: string;
  toAccountId: string;
  /** The amount in kobo. Always a whole number. */
  amountMinor: number;
}

export interface WalletFundSubscriptionInput {
  /** Id (UUID) of the customer account that pays for the units. */
  accountId: string;
  /** Code of the fund, for example `DEMO-MMF`. */
  fundCode: string;
  /** Amount to invest, in kobo: a positive whole number. */
  amountMinor: number;
  /**
   * Unique per order. Also sent as the Idempotency-Key header, and the wallet uses it as the
   * order reference.
   */
  reference: string;
}

export interface WalletFundOrder {
  id: string;
  reference: string;
  fundCode: string;
  accountId: string;
  type: string;
  status: string;
  /** The amount in kobo for a subscription, or null for a redemption. */
  amountMinor: number | null;
  /** The units as a decimal string with 6 decimals, or null until the order has been priced. */
  units: string | null;
  /** The date the order is priced for, as YYYY-MM-DD. */
  orderDate: string;
}

const DEFAULT_TIMEOUT_MS = 5000;

/** Visible ASCII only, no spaces, 1 to 255 characters: safe as a header value and as a URL segment. */
const REFERENCE_PATTERN = /^[\x21-\x7E]{1,255}$/;

/** A fund code goes into the URL path, so it follows the same rule as a reference. */
const FUND_CODE_PATTERN = REFERENCE_PATTERN;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function messageFrom(body: unknown): string | undefined {
  return isRecord(body) && typeof body.message === 'string' ? body.message : undefined;
}

function codeFrom(body: unknown): string | undefined {
  return isRecord(body) && typeof body.code === 'string' ? body.code : undefined;
}

function isJsonObject(value: unknown): boolean {
  return isRecord(value) && !Array.isArray(value);
}

function parseAccount(body: unknown): WalletAccount {
  if (
    isRecord(body) &&
    typeof body.id === 'string' &&
    typeof body.owner_ref === 'string' &&
    typeof body.currency === 'string' &&
    typeof body.balance_minor === 'number' &&
    Number.isInteger(body.balance_minor)
  ) {
    return {
      id: body.id,
      ownerRef: body.owner_ref,
      currency: body.currency,
      balanceMinor: body.balance_minor,
    };
  }

  throw new WalletServerError('The wallet returned an account in an unexpected format.', undefined, body);
}

function parseTransfer(body: unknown): WalletTransfer {
  if (
    isRecord(body) &&
    typeof body.id === 'string' &&
    typeof body.reference === 'string' &&
    typeof body.type === 'string' &&
    typeof body.status === 'string' &&
    typeof body.from_account_id === 'string' &&
    typeof body.to_account_id === 'string' &&
    typeof body.amount_minor === 'number' &&
    Number.isInteger(body.amount_minor)
  ) {
    return {
      id: body.id,
      reference: body.reference,
      type: body.type,
      status: body.status,
      fromAccountId: body.from_account_id,
      toAccountId: body.to_account_id,
      amountMinor: body.amount_minor,
    };
  }

  throw new WalletServerError('The wallet returned a transfer in an unexpected format.', undefined, body);
}

function parseFundOrder(body: unknown): WalletFundOrder {
  if (
    isRecord(body) &&
    typeof body.id === 'string' &&
    typeof body.reference === 'string' &&
    typeof body.fund_code === 'string' &&
    typeof body.account_id === 'string' &&
    typeof body.type === 'string' &&
    typeof body.status === 'string' &&
    typeof body.order_date === 'string' &&
    (body.amount_minor === null ||
      (typeof body.amount_minor === 'number' && Number.isInteger(body.amount_minor))) &&
    (body.units === null || typeof body.units === 'string')
  ) {
    return {
      id: body.id,
      reference: body.reference,
      fundCode: body.fund_code,
      accountId: body.account_id,
      type: body.type,
      status: body.status,
      amountMinor: body.amount_minor,
      units: body.units,
      orderDate: body.order_date,
    };
  }

  throw new WalletServerError('The wallet returned a fund order in an unexpected format.', undefined, body);
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function toNetworkError(error: unknown, timeoutMs: number): WalletNetworkError {
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return new WalletTimeoutError(`The wallet did not answer within ${timeoutMs} ms.`, { cause: error });
  }

  // fetch reports the real reason (for example ECONNREFUSED) on the error's cause.
  const cause = error instanceof Error ? error.cause : undefined;
  const reason =
    isRecord(cause) && typeof cause.code === 'string'
      ? cause.code
      : error instanceof Error
        ? error.message
        : 'unknown error';

  return new WalletNetworkError(`Could not reach the wallet: ${reason}.`, { cause: error });
}

/**
 * Small HTTP client for the wallet API. It adds the base URL and the service token,
 * asks for JSON, and turns every failure into a typed error.
 */
export class WalletClient {
  private readonly baseUrl: string;
  private readonly serviceToken: string;
  private readonly timeoutMs: number;

  constructor(options: WalletClientOptions) {
    this.baseUrl = options.baseUrl;
    this.serviceToken = options.serviceToken;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /**
   * Call the wallet and return the parsed JSON body of a 2xx response.
   * `path` starts with a slash, for example `/api/accounts/by-owner/0803...`.
   *
   * @throws WalletRequestError for any 4xx
   * @throws WalletServerError for a 5xx, a redirect, or a success that is not JSON
   * @throws WalletNetworkError (or WalletTimeoutError) when the wallet cannot be reached in time
   */
  async request<T = unknown>(
    method: 'GET' | 'POST',
    path: string,
    options: WalletRequestOptions = {},
  ): Promise<T> {
    // The token is applied last so a caller can never replace it.
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...options.headers,
      Authorization: `Bearer ${this.serviceToken}`,
    };

    let body: string | undefined;

    if (options.body !== undefined) {
      body = JSON.stringify(options.body);
      headers['Content-Type'] = 'application/json';
    }

    let status: number;
    let text: string;

    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body,
        // Never follow a redirect: it could turn a POST into a GET and hide a misconfigured URL.
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      status = response.status;
      text = await response.text();
    } catch (error) {
      throw toNetworkError(error, this.timeoutMs);
    }

    const parsed = text === '' ? undefined : parseJson(text);

    if (status >= 200 && status < 300) {
      if (parsed === undefined) {
        return undefined as T;
      }

      if (!parsed.ok) {
        throw new WalletServerError('The wallet answered with a response that is not valid JSON.', status, text);
      }

      return parsed.value as T;
    }

    const responseBody = parsed === undefined ? undefined : parsed.ok ? parsed.value : text;

    if (status >= 400 && status < 500) {
      throw new WalletRequestError(status, responseBody);
    }

    throw new WalletServerError(`The wallet answered with status ${status}.`, status, responseBody);
  }

  /**
   * Find the customer account that belongs to a phone number. Returns null when the wallet
   * has no such account. The phone is looked up exactly as given.
   *
   * @throws WalletRequestError for any other 4xx, for example a wrong service token
   * @throws WalletServerError when the wallet fails or answers with an unexpected format
   * @throws WalletNetworkError when the wallet cannot be reached in time
   */
  async getAccountByOwner(phone: string): Promise<WalletAccount | null> {
    try {
      const body = await this.request('GET', `/api/accounts/by-owner/${encodeURIComponent(phone)}`);

      return parseAccount(body);
    } catch (error) {
      // A 404 with a JSON body is the wallet saying "no such account". A 404 without one comes
      // from somewhere else (a proxy, a wrong WALLET_URL) and stays a real error.
      if (error instanceof WalletRequestError && error.status === 404 && isJsonObject(error.body)) {
        return null;
      }

      throw error;
    }
  }

  /**
   * Move money between two wallet accounts. The `reference` is also sent as the
   * `Idempotency-Key`, so trying the same transfer again (for example after a timeout)
   * can never move the money twice. Always retry with the same reference.
   *
   * @throws RangeError before anything is sent, when the amount or the reference is not valid
   * @throws WalletRequestError for any 4xx, for example code `insufficient_funds`
   * @throws WalletServerError when the wallet fails or answers with an unexpected format
   * @throws WalletNetworkError (or WalletTimeoutError) when the wallet cannot be reached in time
   */
  async transfer(input: WalletTransferInput): Promise<WalletTransfer> {
    const { from, to, amount, reference } = input;

    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new RangeError('The amount must be a positive whole number of kobo.');
    }

    if (!REFERENCE_PATTERN.test(reference)) {
      throw new RangeError('The reference must be 1 to 255 visible ASCII characters, with no spaces.');
    }

    const body = await this.request('POST', '/api/transfers', {
      body: { reference, from_account_id: from, to_account_id: to, amount_minor: amount },
      headers: { 'Idempotency-Key': reference },
    });

    return parseTransfer(body);
  }

  /**
   * Buy units of a fund. The wallet takes `amountMinor` kobo from the account and creates a
   * pending order; the units are allocated later, when the fund publishes its NAV. The
   * `reference` is also sent as the `Idempotency-Key` (the wallet uses it as the order
   * reference), so trying the same order again, for example after a timeout, can never charge
   * twice. Always retry with the same reference.
   *
   * @throws RangeError before anything is sent, when the amount, reference or fund code is not valid
   * @throws WalletRequestError for any 4xx, for example code `insufficient_funds`,
   *   `fund_inactive` or `fund_not_found`
   * @throws WalletServerError when the wallet fails or answers with an unexpected format
   * @throws WalletNetworkError (or WalletTimeoutError) when the wallet cannot be reached in time
   */
  async subscribeFund(input: WalletFundSubscriptionInput): Promise<WalletFundOrder> {
    const { accountId, fundCode, amountMinor, reference } = input;

    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      throw new RangeError('The amount must be a positive whole number of kobo.');
    }

    if (!REFERENCE_PATTERN.test(reference)) {
      throw new RangeError('The reference must be 1 to 255 visible ASCII characters, with no spaces.');
    }

    if (!FUND_CODE_PATTERN.test(fundCode)) {
      throw new RangeError('The fund code must be 1 to 255 visible ASCII characters, with no spaces.');
    }

    const body = await this.request('POST', `/api/funds/${encodeURIComponent(fundCode)}/orders`, {
      body: { type: 'subscription', account_id: accountId, amount_minor: amountMinor },
      headers: { 'Idempotency-Key': reference },
    });

    return parseFundOrder(body);
  }
}