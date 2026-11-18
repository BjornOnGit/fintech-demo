<?php

namespace Tests\Feature;

use App\Exceptions\InsufficientFundsException;
use App\Models\Account;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use App\Services\LedgerService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class LedgerInvariantTest extends TestCase
{
    use RefreshDatabase;

    public function test_ledger_stays_balanced_after_mixed_transfers(): void
    {
        $ledger = new LedgerService;

        // Every account starts at 0 so that balance == net of its entries.
        // Money enters through an allow_negative clearing account, like FUNDING_CLEARING.
        $clearing = Account::factory()->create(['allow_negative' => true]);
        $a = Account::factory()->create();
        $b = Account::factory()->create();
        $c = Account::factory()->create();
        $d = Account::factory()->create();

        $attempt = function (Account $from, Account $to, int $amount) use ($ledger): bool {
            $transfer = Transfer::factory()->create([
                'from_account_id' => $from->id,
                'to_account_id' => $to->id,
                'amount_minor' => $amount,
            ]);

            try {
                $ledger->post($transfer, $from, $to, $amount);

                return true;
            } catch (InsufficientFundsException) {
                return false;
            }
        };

        // Fund the four accounts.
        $this->assertTrue($attempt($clearing, $a, 10000));
        $this->assertTrue($attempt($clearing, $b, 5000));
        $this->assertTrue($attempt($clearing, $c, 2000));
        $this->assertTrue($attempt($clearing, $d, 1000));

        // 10 mixed transfers: 8 succeed, 2 are rejected for insufficient funds.
        $transfers = [
            [$a, $b, 3000],
            [$b, $c, 4500],
            [$c, $d, 6000],
            [$d, $a, 2500],
            [$a, $c, 9000],
            [$c, $b, 1000],
            [$d, $b, 99999], // rejected
            [$b, $d, 4500],  // spends the exact balance
            [$a, $d, 501],   // rejected
            [$d, $c, 250],
        ];

        $results = array_map(fn ($t) => $attempt(...$t), $transfers);

        $this->assertSame(
            [true, true, true, true, true, true, false, true, false, true],
            $results
        );

        // Invariant 1: total debits equal total credits.
        $debits = (int) LedgerEntry::where('direction', 'debit')->sum('amount_minor');
        $credits = (int) LedgerEntry::where('direction', 'credit')->sum('amount_minor');

        $this->assertGreaterThan(0, $debits);
        $this->assertSame($debits, $credits);

        // 4 funding + 8 successful transfers, two entries each. Rejected transfers wrote nothing.
        $this->assertSame(24, LedgerEntry::count());

        // Invariant 2: each account's balance equals the net of its own entries.
        foreach ([$clearing, $a, $b, $c, $d] as $account) {
            $accountCredits = (int) LedgerEntry::where('account_id', $account->id)
                ->where('direction', 'credit')
                ->sum('amount_minor');
            $accountDebits = (int) LedgerEntry::where('account_id', $account->id)
                ->where('direction', 'debit')
                ->sum('amount_minor');

            $this->assertSame(
                $accountCredits - $accountDebits,
                $account->fresh()->balance_minor,
                "Balance does not match entries for account {$account->id}"
            );
        }

        // No money was created or destroyed: all balances still sum to zero.
        $this->assertSame(0, (int) Account::sum('balance_minor'));
    }
}