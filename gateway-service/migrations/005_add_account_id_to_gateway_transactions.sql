-- The wallet account a charge is for, so a confirmed payment knows whom to credit. It is a plain
-- uuid, not a foreign key, because the account lives in the wallet's own database. Rows created
-- before this column have no account, so it stays nullable here and the API requires it for every
-- new charge.
ALTER TABLE gateway_transactions ADD COLUMN account_id uuid;