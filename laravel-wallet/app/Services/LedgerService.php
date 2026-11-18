<?php

namespace App\Services;

use App\Exceptions\InsufficientFundsException;
use App\Models\Account;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use App\Support\Money;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;

class LedgerService
{
    /**
     * Lock the given accounts for update, always in ascending id order,
     * so concurrent transfers acquire locks in the same order and cannot deadlock.
     * Must be called inside a database transaction.
     *
     * @param  array<int, string>  $ids
     * @return Collection<int, Account>
     */
    public function lockAccounts(array $ids): Collection
    {
        return Account::query()
            ->whereIn('id', array_values(array_unique($ids)))
            ->orderBy('id')
            ->lockForUpdate()
            ->get();
    }

    /**
     * Post a transfer: debit $from, credit $to, and write one ledger entry for each.
     * Runs in a single transaction. $amount is an integer in kobo.
     *
     * @throws InvalidArgumentException when $from and $to are the same account or the amount is invalid
     * @throws InsufficientFundsException when a non-allow_negative account would go below zero
     */
    public function post(Transfer $transfer, Account $from, Account $to, int $amount): void
    {
        if ($from->id === $to->id) {
            throw new InvalidArgumentException('Cannot transfer to the same account.');
        }

        $amount = Money::normalize($amount);

        DB::transaction(function () use ($transfer, $from, $to, $amount) {
            $locked = $this->lockAccounts([$from->id, $to->id])->keyBy('id');

            $debitAccount = $locked[$from->id];
            $creditAccount = $locked[$to->id];

            if (! $debitAccount->allow_negative && $debitAccount->balance_minor < $amount) {
                throw new InsufficientFundsException('Insufficient funds.');
            }

            $debitAccount->balance_minor -= $amount;
            $debitAccount->save();

            $creditAccount->balance_minor += $amount;
            $creditAccount->save();

            LedgerEntry::create([
                'transfer_id' => $transfer->id,
                'account_id' => $debitAccount->id,
                'direction' => LedgerEntry::DIRECTION_DEBIT,
                'amount_minor' => $amount,
                'balance_after_minor' => $debitAccount->balance_minor,
            ]);

            LedgerEntry::create([
                'transfer_id' => $transfer->id,
                'account_id' => $creditAccount->id,
                'direction' => LedgerEntry::DIRECTION_CREDIT,
                'amount_minor' => $amount,
                'balance_after_minor' => $creditAccount->balance_minor,
            ]);
        });
    }
}