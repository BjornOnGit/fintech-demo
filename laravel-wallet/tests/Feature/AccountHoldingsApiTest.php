<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\Fund;
use App\Models\FundHolding;
use Carbon\Carbon;
use Database\Seeders\FundSeeder;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Str;
use Tests\TestCase;

class AccountHoldingsApiTest extends TestCase
{
    use RefreshDatabase;

    private const TOKEN = 'secret-service-token';

    private Fund $fund;

    private Account $user;

    protected function setUp(): void
    {
        parent::setUp();

        Queue::fake();
        config(['wallet.service_token' => self::TOKEN]);
        $this->seed(SystemAccountsSeeder::class);
        $this->seed(FundSeeder::class);

        $this->fund = Fund::where('code', 'DEMO-MMF')->firstOrFail();
        $this->user = Account::factory()->create(['balance_minor' => 500000]);
    }

    public function test_returns_the_holding_after_a_priced_subscription(): void
    {
        $this->travelTo(Carbon::parse('2026-12-01 13:00:00'));

        $this->postJson('/api/funds/DEMO-MMF/orders', [
            'type' => 'subscription',
            'account_id' => $this->user->id,
            'amount_minor' => 100000,
        ], ['Idempotency-Key' => 'order-key'])->assertCreated();

        // Before the NAV is published nothing has been allocated yet.
        $this->getJson("/api/accounts/{$this->user->id}/holdings")
            ->assertOk()
            ->assertExactJson(['account_id' => $this->user->id, 'holdings' => []]);

        $this->postJson('/api/internal/funds/DEMO-MMF/nav', [
            'nav_date' => '2026-12-01',
            'nav_per_unit' => '12.5',
        ], ['Authorization' => 'Bearer ' . self::TOKEN])->assertCreated();

        $this->getJson("/api/accounts/{$this->user->id}/holdings")
            ->assertOk()
            ->assertExactJson([
                'account_id' => $this->user->id,
                'holdings' => [
                    ['fund_code' => 'DEMO-MMF', 'units' => '8000.000000'],
                ],
            ]);
    }

    public function test_returns_an_empty_list_for_an_account_with_no_holdings(): void
    {
        $this->getJson("/api/accounts/{$this->user->id}/holdings")
            ->assertOk()
            ->assertExactJson(['account_id' => $this->user->id, 'holdings' => []]);
    }

    public function test_lists_every_fund_sorted_by_code_and_only_this_accounts_holdings(): void
    {
        $other = Fund::factory()->create(['code' => 'AAA-FUND']);
        $someoneElse = Account::factory()->create();

        FundHolding::create(['account_id' => $this->user->id, 'fund_id' => $this->fund->id, 'units' => '12.5']);
        FundHolding::create(['account_id' => $this->user->id, 'fund_id' => $other->id, 'units' => '0.000001']);
        FundHolding::create(['account_id' => $someoneElse->id, 'fund_id' => $this->fund->id, 'units' => '999']);

        $this->getJson("/api/accounts/{$this->user->id}/holdings")
            ->assertOk()
            ->assertExactJson([
                'account_id' => $this->user->id,
                'holdings' => [
                    ['fund_code' => 'AAA-FUND', 'units' => '0.000001'],
                    ['fund_code' => 'DEMO-MMF', 'units' => '12.500000'],
                ],
            ]);
    }

    public function test_a_fully_redeemed_holding_is_not_listed(): void
    {
        FundHolding::create(['account_id' => $this->user->id, 'fund_id' => $this->fund->id, 'units' => '0']);

        $this->getJson("/api/accounts/{$this->user->id}/holdings")
            ->assertOk()
            ->assertExactJson(['account_id' => $this->user->id, 'holdings' => []]);
    }

    public function test_returns_404_for_an_unknown_account(): void
    {
        $this->getJson('/api/accounts/' . Str::uuid() . '/holdings')->assertNotFound();
    }

    public function test_returns_404_for_an_id_that_is_not_a_uuid(): void
    {
        $this->getJson('/api/accounts/not-a-uuid/holdings')->assertNotFound();
    }

    public function test_returns_404_for_a_system_account(): void
    {
        $pool = Account::where('owner_ref', SystemAccountsSeeder::FUND_POOL)->firstOrFail();

        FundHolding::create(['account_id' => $pool->id, 'fund_id' => $this->fund->id, 'units' => '5']);

        $this->getJson("/api/accounts/{$pool->id}/holdings")->assertNotFound();
    }
}