<?php

namespace Tests\Feature;

use App\Exceptions\InsufficientFundsException;
use App\Models\Account;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use App\Services\LedgerService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;
use Tests\TestCase;

class LedgerServiceTest extends TestCase
{
    use RefreshDatabase;

    public function test_lock_accounts_returns_accounts_in_ascending_id_order_regardless_of_input_order(): void
    {
        $ascending = Account::factory()->count(3)->create()->pluck('id')->all();
        sort($ascending);

        $inputOrders = [
            $ascending,
            array_reverse($ascending),
            [$ascending[1], $ascending[2], $ascending[0]],
        ];

        foreach ($inputOrders as $input) {
            $locked = DB::transaction(fn () => (new LedgerService)->lockAccounts($input));

            $this->assertSame($ascending, $locked->pluck('id')->all());
        }
    }

    public function test_lock_accounts_ignores_duplicate_ids(): void
    {
        $account = Account::factory()->create();

        $locked = DB::transaction(
            fn () => (new LedgerService)->lockAccounts([$account->id, $account->id])
        );

        $this->assertCount(1, $locked);
    }

    public function test_post_moves_the_exact_amount_and_writes_two_entries(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create(['balance_minor' => 1000]);
        $transfer = Transfer::factory()->create([
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
            'amount_minor' => 1500,
        ]);

        (new LedgerService)->post($transfer, $from, $to, 1500);

        $this->assertSame(3500, $from->fresh()->balance_minor);
        $this->assertSame(2500, $to->fresh()->balance_minor);

        $entries = LedgerEntry::where('transfer_id', $transfer->id)->get();
        $this->assertCount(2, $entries);

        $debit = $entries->firstWhere('direction', 'debit');
        $credit = $entries->firstWhere('direction', 'credit');

        $this->assertSame($from->id, $debit->account_id);
        $this->assertSame(1500, $debit->amount_minor);
        $this->assertSame(3500, $debit->balance_after_minor);

        $this->assertSame($to->id, $credit->account_id);
        $this->assertSame(1500, $credit->amount_minor);
        $this->assertSame(2500, $credit->balance_after_minor);
    }

    public function test_post_rejects_a_non_positive_amount_and_writes_nothing(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create();
        $transfer = Transfer::factory()->create([
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
        ]);

        try {
            (new LedgerService)->post($transfer, $from, $to, 0);
            $this->fail('Expected InvalidArgumentException was not thrown.');
        } catch (InvalidArgumentException) {
            $this->assertSame(5000, $from->fresh()->balance_minor);
            $this->assertSame(0, LedgerEntry::count());
        }
    }

    public function test_post_throws_on_insufficient_funds_and_writes_nothing(): void
    {
        $from = Account::factory()->create(['balance_minor' => 1000]);
        $to = Account::factory()->create(['balance_minor' => 200]);
        $transfer = Transfer::factory()->create([
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
            'amount_minor' => 1500,
        ]);

        try {
            (new LedgerService)->post($transfer, $from, $to, 1500);
            $this->fail('Expected InsufficientFundsException was not thrown.');
        } catch (InsufficientFundsException) {
            $this->assertSame(1000, $from->fresh()->balance_minor);
            $this->assertSame(200, $to->fresh()->balance_minor);
            $this->assertSame(0, LedgerEntry::count());
        }
    }

    public function test_post_allows_spending_the_exact_balance(): void
    {
        $from = Account::factory()->create(['balance_minor' => 1000]);
        $to = Account::factory()->create();
        $transfer = Transfer::factory()->create([
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
            'amount_minor' => 1000,
        ]);

        (new LedgerService)->post($transfer, $from, $to, 1000);

        $this->assertSame(0, $from->fresh()->balance_minor);
        $this->assertSame(1000, $to->fresh()->balance_minor);
    }

    public function test_post_lets_an_allow_negative_account_go_below_zero(): void
    {
        $from = Account::factory()->create(['balance_minor' => 0, 'allow_negative' => true]);
        $to = Account::factory()->create();
        $transfer = Transfer::factory()->create([
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
            'amount_minor' => 700,
        ]);

        (new LedgerService)->post($transfer, $from, $to, 700);

        $this->assertSame(-700, $from->fresh()->balance_minor);
        $this->assertSame(700, $to->fresh()->balance_minor);
    }

    public function test_post_rejects_the_same_account_on_both_sides_and_writes_nothing(): void
    {
        $account = Account::factory()->create(['balance_minor' => 5000]);
        $sameAccountAgain = Account::find($account->id);
        $transfer = Transfer::factory()->create([
            'from_account_id' => $account->id,
            'to_account_id' => $account->id,
            'amount_minor' => 1000,
        ]);

        try {
            (new LedgerService)->post($transfer, $account, $sameAccountAgain, 1000);
            $this->fail('Expected InvalidArgumentException was not thrown.');
        } catch (InvalidArgumentException) {
            $this->assertSame(5000, $account->fresh()->balance_minor);
            $this->assertSame(0, LedgerEntry::count());
        }
    }
}