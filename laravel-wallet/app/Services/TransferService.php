<?php

namespace App\Services;

use App\Exceptions\ReferenceConflictException;
use App\Jobs\SendTransactionNotification;
use App\Models\Account;
use App\Models\Transfer;
use App\Support\Money;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\DB;
use RuntimeException;
use Throwable;

class TransferService
{
    public function __construct(private LedgerService $ledger)
    {
    }

    /**
     * Create an internal transfer and post it to the ledger in one transaction.
     * $amount is an integer in kobo. Any failure rolls everything back,
     * including the transfer row.
     *
     * If a transfer with this reference already exists, it is returned as is
     * and nothing new is written.
     *
     * After a successful commit, a notification job is dispatched.
     */
    public function createInternal(string $reference, string $fromId, string $toId, int $amount): Transfer
    {
        $existing = Transfer::where('reference', $reference)->first();

        if ($existing) {
            return $existing;
        }

        return $this->createTransfer(
            Transfer::TYPE_INTERNAL,
            $reference,
            $fromId,
            $toId,
            Money::normalize($amount)
        );
    }

    /**
     * Credit a customer account with money that arrived from outside, paid for by the
     * FUNDING_CLEARING system account (which is allowed to go negative).
     * $amount is an integer in kobo.
     *
     * If this reference was already processed, the original transfer is returned and nothing
     * is credited again. A reference that was used for something different is a conflict.
     * This also holds when two calls with the same new reference arrive at the same moment.
     *
     * @throws ReferenceConflictException when the reference exists but belongs to a different transfer
     * @throws RuntimeException when the FUNDING_CLEARING account has not been seeded
     */
    public function createFunding(string $reference, string $accountId, int $amount): Transfer
    {
        $amount = Money::normalize($amount);

        $existing = Transfer::where('reference', $reference)->first();

        if ($existing) {
            return $this->matchingFunding($existing, $accountId, $amount);
        }

        $clearing = Account::where('owner_ref', SystemAccountsSeeder::FUNDING_CLEARING)
            ->where('is_system', true)
            ->first();

        if ($clearing === null) {
            throw new RuntimeException(
                'The FUNDING_CLEARING system account is missing. Run: php artisan db:seed --class=SystemAccountsSeeder'
            );
        }

        try {
            return $this->createTransfer(
                Transfer::TYPE_FUNDING,
                $reference,
                $clearing->id,
                $accountId,
                $amount
            );
        } catch (UniqueConstraintViolationException $e) {
            // Another call with the same reference committed between our lookup and our insert.
            // Our own transaction has already rolled back, so nothing of ours was written.
            $existing = Transfer::where('reference', $reference)->first();

            if ($existing === null) {
                throw $e;
            }

            return $this->matchingFunding($existing, $accountId, $amount);
        }
    }

    /**
     * A replayed reference is only a replay if it is the same funding credit:
     * same type, same account, same amount.
     *
     * @throws ReferenceConflictException
     */
    private function matchingFunding(Transfer $existing, string $accountId, int $amount): Transfer
    {
        $matches = $existing->type === Transfer::TYPE_FUNDING
            && $existing->to_account_id === strtolower($accountId)
            && $existing->amount_minor === $amount;

        if (! $matches) {
            throw new ReferenceConflictException('This reference was already used for a different transfer.');
        }

        return $existing;
    }

    /**
     * Insert the transfer row and post it to the ledger in one transaction,
     * then dispatch the notification once it has committed.
     *
     * $amount must already be a valid integer in kobo. The optional $inTransaction callback
     * is called with the transfer after it has been posted and marked successful, still
     * inside the same transaction, so anything it writes commits or rolls back with the transfer.
     */
    public function createTransfer(
        string $type,
        string $reference,
        string $fromId,
        string $toId,
        int $amount,
        ?callable $inTransaction = null
    ): Transfer {
        $transfer = DB::transaction(function () use ($type, $reference, $fromId, $toId, $amount, $inTransaction) {
            // Take the row locks first. Inserting the transfer row below puts a shared lock on
            // both accounts (through the foreign keys), and doing that before the exclusive
            // locks in LedgerService can deadlock two concurrent transfers.
            $this->ledger->lockAccounts([$fromId, $toId]);

            $from = Account::findOrFail($fromId);
            $to = Account::findOrFail($toId);

            $transfer = Transfer::create([
                'reference' => $reference,
                'type' => $type,
                'status' => Transfer::STATUS_PENDING,
                'from_account_id' => $from->id,
                'to_account_id' => $to->id,
                'amount_minor' => $amount,
            ]);

            $this->ledger->post($transfer, $from, $to, $amount);

            $transfer->update(['status' => Transfer::STATUS_SUCCESS]);

            if ($inTransaction !== null) {
                $inTransaction($transfer);
            }

            return $transfer;
        });

        $this->notify($transfer);

        return $transfer;
    }

    /**
     * Dispatch the notification. This runs after the transfer has committed,
     * and a queue problem must never undo or block a completed transfer.
     */
    private function notify(Transfer $transfer): void
    {
        try {
            SendTransactionNotification::dispatch($transfer->reference);
        } catch (Throwable $e) {
            report($e);
        }
    }
}