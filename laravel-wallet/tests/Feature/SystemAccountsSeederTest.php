<?php

namespace Tests\Feature;

use App\Models\Account;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class SystemAccountsSeederTest extends TestCase
{
    use RefreshDatabase;

    public function test_seeding_twice_leaves_exactly_two_system_accounts(): void
    {
        $this->seed(SystemAccountsSeeder::class);
        $this->seed(SystemAccountsSeeder::class);

        $this->assertSame(2, Account::where('is_system', true)->count());
        $this->assertSame(1, Account::where('owner_ref', SystemAccountsSeeder::FUNDING_CLEARING)->count());
        $this->assertSame(1, Account::where('owner_ref', SystemAccountsSeeder::FUND_POOL)->count());
    }

    public function test_system_accounts_have_the_right_flags(): void
    {
        $this->seed(SystemAccountsSeeder::class);

        $clearing = Account::where('owner_ref', SystemAccountsSeeder::FUNDING_CLEARING)->first();
        $pool = Account::where('owner_ref', SystemAccountsSeeder::FUND_POOL)->first();

        $this->assertTrue($clearing->is_system);
        $this->assertTrue($clearing->allow_negative);
        $this->assertTrue($pool->is_system);
        $this->assertFalse($pool->allow_negative);
        $this->assertSame(0, $clearing->balance_minor);
        $this->assertSame(0, $pool->balance_minor);
    }

    public function test_reseeding_does_not_reset_balances(): void
    {
        $this->seed(SystemAccountsSeeder::class);

        Account::where('owner_ref', SystemAccountsSeeder::FUND_POOL)->update(['balance_minor' => 5000]);

        $this->seed(SystemAccountsSeeder::class);

        $this->assertSame(
            5000,
            Account::where('owner_ref', SystemAccountsSeeder::FUND_POOL)->first()->balance_minor
        );
    }
}