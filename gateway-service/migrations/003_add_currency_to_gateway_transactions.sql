-- Rows that exist before this migration are backfilled with NGN, then the default is dropped so
-- every new row must state its currency explicitly.
ALTER TABLE gateway_transactions ADD COLUMN currency text NOT NULL DEFAULT 'NGN';
ALTER TABLE gateway_transactions ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE gateway_transactions
  ADD CONSTRAINT gateway_transactions_currency_check CHECK (currency ~ '^[A-Z]{3}$');