// Everything this client throws is a WalletError, so a caller can tell the cases apart:
//   WalletRequestError   the wallet refused the request (4xx). Sending it again will not help.
//   WalletServerError    the wallet failed (5xx). Trying again later may work.
//   WalletNetworkError   the wallet could not be reached. Trying again later may work.
//   WalletTimeoutError   the wallet did not answer in time. The credit may or may not have happened.
//   WalletResponseError  the wallet answered in a way this client does not understand. The credit
//                        may or may not have happened.
// Crediting is safe to repeat with the same reference: the wallet credits once and answers 200.

export class WalletError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class WalletRequestError extends WalletError {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

export class WalletServerError extends WalletError {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class WalletNetworkError extends WalletError {}

export class WalletTimeoutError extends WalletError {}

export class WalletResponseError extends WalletError {}

export interface WalletClientOptions {
  baseUrl: string;
  serviceToken: string;
  timeoutMs?: number;
}

export interface FundingCreditInput {
  reference: string;
  accountId: string;
  amountMinor: number;
}

export interface FundingCreditResult {
  // True when this call credited the account (201), false when the wallet had already credited
  // this reference and just confirmed it (200).
  created: boolean;
}

const DEFAULT_TIMEOUT_MS = 5000;
const REFERENCE = /^[\x21-\x7E]{1,255}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class WalletClient {
  readonly timeoutMs: number;
  private readonly baseUrl: string;
  private readonly serviceToken: string;

  constructor(options: WalletClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.serviceToken = options.serviceToken;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  // Credits an account for a confirmed funding. Money is a whole number of kobo.
  async creditFunding(input: FundingCreditInput): Promise<FundingCreditResult> {
    if (!REFERENCE.test(input.reference)) {
      throw new TypeError('reference must be 1 to 255 visible ASCII characters');
    }

    if (!UUID.test(input.accountId)) {
      throw new TypeError('accountId must be a UUID');
    }

    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
      throw new TypeError(`amountMinor must be a positive safe integer, got ${input.amountMinor}`);
    }

    const { status, text } = await this.post('/api/internal/funding/credit', {
      reference: input.reference,
      account_id: input.accountId,
      amount_minor: input.amountMinor,
    });

    if (status === 200 || status === 201) {
      if (!isJsonObject(text)) {
        throw new WalletResponseError(`The wallet answered ${status} with something that is not a JSON object`);
      }

      return { created: status === 201 };
    }

    if (status >= 400 && status < 500) {
      const { message, code } = readError(text);

      throw new WalletRequestError(status, code, message ?? `The wallet refused the request (${status})`);
    }

    if (status >= 500) {
      throw new WalletServerError(status, `The wallet failed (${status})`);
    }

    throw new WalletResponseError(`The wallet answered with an unexpected status (${status})`);
  }

  // Redirects are never followed: the wallet is called at an address we chose, and an answer
  // pointing somewhere else is not something to trust with a service token.
  private async post(path: string, body: unknown): Promise<{ status: number; text: string }> {
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          Authorization: `Bearer ${this.serviceToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      return { status: response.status, text: await response.text() };
    } catch (error) {
      if ((error as { name?: string }).name === 'TimeoutError') {
        throw new WalletTimeoutError(`The wallet did not answer within ${this.timeoutMs} ms`, { cause: error });
      }

      throw new WalletNetworkError('The wallet could not be reached', { cause: error });
    }
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isJsonObject(text: string): boolean {
  const parsed = parseJson(text);

  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
}

function readError(text: string): { message?: string; code?: string } {
  const parsed = parseJson(text);

  if (typeof parsed !== 'object' || parsed === null) {
    return {};
  }

  const { message, code } = parsed as { message?: unknown; code?: unknown };

  return {
    message: typeof message === 'string' ? message : undefined,
    code: typeof code === 'string' ? code : undefined,
  };
}