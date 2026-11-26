import express, { Router, type ErrorRequestHandler, type Response } from 'express';
import { handleMenu, type MenuDependencies } from '../menu';

/** The four fields a telco sends with every USSD request. */
export interface UssdRequest {
  sessionId: string;
  serviceCode: string;
  phoneNumber: string;
  /** What the customer has entered so far, steps joined by `*`. Empty on the first request. */
  text: string;
}

const INVALID_REQUEST = 'END Invalid request';

/**
 * The session id ends up inside wallet references and HTTP headers, so keep it to visible
 * ASCII with no spaces. The limit leaves room for the prefix and suffix of a reference.
 */
const SESSION_ID_PATTERN = /^[\x21-\x7E]{1,200}$/;

function stringField(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name];

  // A field sent twice arrives as an array, which is not a valid request.
  return typeof value === 'string' ? value : undefined;
}

/**
 * Read the fields of a USSD request. Returns null if the request is not valid.
 *
 * The three identifiers must be present and not blank, and are trimmed. `text` must be present
 * but may be empty, because the first request of a session has no text yet. It is kept exactly
 * as received.
 */
export function parseUssdRequest(body: unknown): UssdRequest | null {
  if (typeof body !== 'object' || body === null) {
    return null;
  }

  const fields = body as Record<string, unknown>;

  const sessionId = stringField(fields, 'sessionId')?.trim();
  const serviceCode = stringField(fields, 'serviceCode')?.trim();
  const phoneNumber = stringField(fields, 'phoneNumber')?.trim();
  const text = stringField(fields, 'text');

  if (sessionId === undefined || serviceCode === undefined || phoneNumber === undefined || text === undefined) {
    return null;
  }

  if (serviceCode === '' || phoneNumber === '' || !SESSION_ID_PATTERN.test(sessionId)) {
    return null;
  }

  return { sessionId, serviceCode, phoneNumber, text };
}

/** Telcos expect a 200 with a plain-text body that starts with CON or END, even for errors. */
function sendUssd(res: Response, text: string): void {
  res.status(200).type('text/plain').send(text);
}

/** A body that cannot be read (for example, too large) is an invalid request, not a server error. */
const rejectUnreadableBody: ErrorRequestHandler = (error, _req, res, next) => {
  const status = (error as { status?: unknown }).status;

  if (typeof status === 'number' && status >= 400 && status < 500) {
    sendUssd(res, INVALID_REQUEST);

    return;
  }

  next(error);
};

export function createUssdRouter(deps: MenuDependencies): Router {
  const router = Router();

  // USSD requests are tiny, so a small limit is plenty.
  router.use(express.urlencoded({ extended: false, limit: '4kb' }));

  router.post('/', async (req, res) => {
    const ussdRequest = parseUssdRequest(req.body);

    if (ussdRequest === null) {
      sendUssd(res, INVALID_REQUEST);

      return;
    }

    try {
      sendUssd(res, await handleMenu(ussdRequest, deps));
    } catch (error) {
      // A telco must always get a CON/END answer, never an error page.
      // Only the message is logged, so the customer's phone number stays out of the logs.
      console.error(`[ussd] request failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      sendUssd(res, 'END Service unavailable, try again');
    }
  });

  router.use(rejectUnreadableBody);

  return router;
}