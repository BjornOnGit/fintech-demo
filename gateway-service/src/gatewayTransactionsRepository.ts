import type { Pool } from 'pg';

export type GatewayTransactionKind = 'charge' | 'payout';
export type GatewayTransactionStatus = 'pending' | 'success' | 'failed';

export interface NewGatewayTransaction {
  reference: string;
  provider: string;
  kind: GatewayTransactionKind;
  amountMinor: number;
  currency: string;
  // The wallet account this transaction is for.
  accountId?: string | null;
}

export interface GatewayTransaction {
  id: string;
  reference: string;
  provider: string;
  kind: GatewayTransactionKind;
  status: GatewayTransactionStatus;
  providerStatus: string | null;
  amountMinor: number;
  currency: string;
  accountId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface GatewayTransactionRow {
  id: string;
  reference: string;
  provider: string;
  kind: GatewayTransactionKind;
  status: GatewayTransactionStatus;
  provider_status: string | null;
  amount_minor: string;
  currency: string;
  account_id: string | null;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS =
  'id, reference, provider, kind, status, provider_status, amount_minor, currency, account_id, created_at, updated_at';

// The amount column is a bigint, which the driver returns as a string. Money stays an integer
// number of kobo, so convert it back and refuse anything a JavaScript number cannot hold exactly.
function toTransaction(row: GatewayTransactionRow): GatewayTransaction {
  const amountMinor = Number(row.amount_minor);

  if (!Number.isSafeInteger(amountMinor)) {
    throw new Error(`Amount ${row.amount_minor} of transaction ${row.reference} is not a safe integer`);
  }

  return {
    id: row.id,
    reference: row.reference,
    provider: row.provider,
    kind: row.kind,
    status: row.status,
    providerStatus: row.provider_status,
    amountMinor,
    currency: row.currency,
    accountId: row.account_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class GatewayTransactionsRepository {
  constructor(private readonly pool: Pool) {}

  // Stores a new `pending` transaction. A reference that already exists is rejected by the
  // database (unique violation, code 23505), and so is a currency that is not a three-letter
  // uppercase code (check violation, code 23514) and an account that is not a UUID (code 22P02).
  async create(transaction: NewGatewayTransaction): Promise<GatewayTransaction> {
    if (!Number.isSafeInteger(transaction.amountMinor) || transaction.amountMinor <= 0) {
      throw new Error(`amountMinor must be a positive safe integer, got ${transaction.amountMinor}`);
    }

    const result = await this.pool.query<GatewayTransactionRow>(
      `INSERT INTO gateway_transactions (reference, provider, kind, amount_minor, currency, account_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${COLUMNS}`,
      [
        transaction.reference,
        transaction.provider,
        transaction.kind,
        transaction.amountMinor,
        transaction.currency,
        transaction.accountId ?? null,
      ],
    );

    return toTransaction(result.rows[0]);
  }

  async findByReference(reference: string): Promise<GatewayTransaction | null> {
    const result = await this.pool.query<GatewayTransactionRow>(
      `SELECT ${COLUMNS} FROM gateway_transactions WHERE reference = $1`,
      [reference],
    );

    return result.rows.length === 0 ? null : toTransaction(result.rows[0]);
  }

  // Sets the status and, when given, the raw provider status. It does not decide whether the
  // transition is allowed; that is the caller's job.
  async updateStatus(
    reference: string,
    status: GatewayTransactionStatus,
    providerStatus?: string,
  ): Promise<GatewayTransaction> {
    const result = await this.pool.query<GatewayTransactionRow>(
      `UPDATE gateway_transactions
       SET status = $2, provider_status = COALESCE($3, provider_status), updated_at = now()
       WHERE reference = $1
       RETURNING ${COLUMNS}`,
      [reference, status, providerStatus ?? null],
    );

    if (result.rows.length === 0) {
      throw new Error(`Gateway transaction ${reference} not found`);
    }

    return toTransaction(result.rows[0]);
  }

  // Moves a transaction from `from` to `to` only if it is still in `from`, in one statement, so
  // two callers can never both act on the same old status. Returns the updated transaction, or
  // null when the transaction does not exist or has already moved on.
  async transition(
    reference: string,
    from: GatewayTransactionStatus,
    to: GatewayTransactionStatus,
    providerStatus?: string,
  ): Promise<GatewayTransaction | null> {
    const result = await this.pool.query<GatewayTransactionRow>(
      `UPDATE gateway_transactions
       SET status = $3, provider_status = COALESCE($4, provider_status), updated_at = now()
       WHERE reference = $1 AND status = $2
       RETURNING ${COLUMNS}`,
      [reference, from, to, providerStatus ?? null],
    );

    return result.rows.length === 0 ? null : toTransaction(result.rows[0]);
  }
}