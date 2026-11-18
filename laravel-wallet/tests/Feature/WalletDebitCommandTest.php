<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class WalletDebitCommandTest extends TestCase
{
    use RefreshDatabase;

    public function test_debits_the_account_into_the_clearing_account(): void
    {
        $this->seed(SystemAccountsSeeder::class);
        $account = Account::factory()->create(['balance_minor' => 5000]);

        $this->artisan('wallet:debit', ['accountId' => $account->id, 'amount' => '1500'])
            ->expectsOutputToContain('New balance: 3500 kobo')
            ->assertExitCode(0);

        $this->assertSame(3500, $account->fresh()->balance_minor);
        $this->assertSame(1500, $this->clearing()->balance_minor);
        $this->assertSame(1, Transfer::count());
        $this->assertSame(2, LedgerEntry::count());
    }

    public function test_a_debit_beyond_the_balance_exits_non_zero_and_changes_nothing(): void
    {
        $this->seed(SystemAccountsSeeder::class);
        $account = Account::factory()->create(['balance_minor' => 1000]);

        $this->artisan('wallet:debit', ['accountId' => $account->id, 'amount' => '1500'])
            ->expectsOutputToContain('Insufficient funds')
            ->assertExitCode(1);

        $this->assertSame(1000, $account->fresh()->balance_minor);
        $this->assertSame(0, $this->clearing()->balance_minor);
        $this->assertSame(0, Transfer::count());
        $this->assertSame(0, LedgerEntry::count());
    }

    public function test_a_debit_of_the_exact_balance_succeeds(): void
    {
        $this->seed(SystemAccountsSeeder::class);
        $account = Account::factory()->create(['balance_minor' => 1000]);

        $this->artisan('wallet:debit', ['accountId' => $account->id, 'amount' => '1000'])
            ->assertExitCode(0);

        $this->assertSame(0, $account->fresh()->balance_minor);
        $this->assertSame(1000, $this->clearing()->balance_minor);
    }

    public function test_invalid_amounts_exit_non_zero_and_change_nothing(): void
    {
        $this->seed(SystemAccountsSeeder::class);
        $account = Account::factory()->create(['balance_minor' => 5000]);

        foreach (['0', '-5', '10.5', '1e3', 'abc', ''] as $amount) {
            $this->artisan('wallet:debit', ['accountId' => $account->id, 'amount' => $amount])
                ->expectsOutputToContain('positive integer')
                ->assertExitCode(1);
        }

        $this->assertSame(5000, $account->fresh()->balance_minor);
        $this->assertSame(0, Transfer::count());
        $this->assertSame(0, LedgerEntry::count());
    }

    public function test_an_unknown_account_exits_non_zero(): void
    {
        $this->seed(SystemAccountsSeeder::class);

        $this->artisan('wallet:debit', ['accountId' => (string) Str::uuid(), 'amount' => '100'])
            ->expectsOutputToContain('Account not found')
            ->assertExitCode(1);

        $this->assertSame(0, Transfer::count());
    }

    public function test_a_malformed_account_id_exits_non_zero(): void
    {
        $this->seed(SystemAccountsSeeder::class);

        $this->artisan('wallet:debit', ['accountId' => 'not-a-uuid', 'amount' => '100'])
            ->expectsOutputToContain('valid UUID')
            ->assertExitCode(1);

        $this->assertSame(0, Transfer::count());
    }

    public function test_a_missing_clearing_account_exits_non_zero(): void
    {
        // The system accounts are deliberately not seeded here.
        $account = Account::factory()->create(['balance_minor' => 5000]);

        $this->artisan('wallet:debit', ['accountId' => $account->id, 'amount' => '100'])
            ->expectsOutputToContain('FUNDING_CLEARING')
            ->assertExitCode(1);

        $this->assertSame(5000, $account->fresh()->balance_minor);
        $this->assertSame(0, Transfer::count());
    }

    public function test_debiting_the_clearing_account_itself_exits_non_zero(): void
    {
        $this->seed(SystemAccountsSeeder::class);
        $clearing = $this->clearing();

        $this->artisan('wallet:debit', ['accountId' => $clearing->id, 'amount' => '100'])
            ->assertExitCode(1);

        $this->assertSame(0, $clearing->fresh()->balance_minor);
        $this->assertSame(0, Transfer::count());
        $this->assertSame(0, LedgerEntry::count());
    }

    private function clearing(): Account
    {
        return Account::where('owner_ref', SystemAccountsSeeder::FUNDING_CLEARING)->firstOrFail();
    }
}