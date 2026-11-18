<?php

namespace App\Console\Commands;

use App\Exceptions\InsufficientFundsException;
use App\Models\Account;
use App\Services\TransferService;
use App\Support\Money;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Console\Command;
use Illuminate\Support\Str;
use InvalidArgumentException;

class WalletDebit extends Command
{
    protected $signature = 'wallet:debit
        {accountId : UUID of the account to debit}
        {amount : Amount in kobo (a positive integer)}';

    protected $description = 'Debit an account into the FUNDING_CLEARING system account';

    public function handle(TransferService $transfers): int
    {
        $accountId = (string) $this->argument('accountId');

        if (! Str::isUuid($accountId)) {
            $this->error('The account id must be a valid UUID.');

            return self::FAILURE;
        }

        try {
            $amount = Money::normalize($this->argument('amount'));
        } catch (InvalidArgumentException $e) {
            $this->error($e->getMessage());

            return self::FAILURE;
        }

        $account = Account::find($accountId);

        if ($account === null) {
            $this->error('Account not found.');

            return self::FAILURE;
        }

        $clearing = Account::where('owner_ref', SystemAccountsSeeder::FUNDING_CLEARING)
            ->where('is_system', true)
            ->first();

        if ($clearing === null) {
            $this->error('The FUNDING_CLEARING system account does not exist. Run: php artisan db:seed --class=SystemAccountsSeeder');

            return self::FAILURE;
        }

        try {
            $transfer = $transfers->createInternal(
                'debit-'.Str::uuid(),
                $account->id,
                $clearing->id,
                $amount
            );
        } catch (InsufficientFundsException) {
            $this->error('Insufficient funds.');

            return self::FAILURE;
        } catch (InvalidArgumentException $e) {
            $this->error($e->getMessage());

            return self::FAILURE;
        }

        $balance = $account->fresh()->balance_minor;

        $this->info("Debited {$amount} kobo from {$account->id}. New balance: {$balance} kobo. Reference: {$transfer->reference}");

        return self::SUCCESS;
    }
}