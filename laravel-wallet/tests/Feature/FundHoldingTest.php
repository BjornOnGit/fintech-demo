<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\Fund;
use App\Models\FundHolding;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class FundHoldingTest extends TestCase
{
    use RefreshDatabase;

    public function test_stores_a_holding_with_six_decimals(): void
    {
        $account = Account::factory()->create();
        $fund = Fund::factory()->create();

        $holding = FundHolding::create([
            'account_id' => $account->id,
            'fund_id' => $fund->id,
            'units' => '12.5',
        ])->fresh();

        $this->assertTrue(Str::isUuid($holding->id));
        $this->assertSame($account->id, $holding->account_id);
        $this->assertSame($fund->id, $holding->fund_id);
        $this->assertSame('12.500000', $holding->units);
    }

    public function test_one_account_can_hold_different_funds_and_one_fund_different_accounts(): void
    {
        $accountA = Account::factory()->create();
        $accountB = Account::factory()->create();
        $fundA = Fund::factory()->create();
        $fundB = Fund::factory()->create();

        FundHolding::create(['account_id' => $accountA->id, 'fund_id' => $fundA->id, 'units' => '1']);
        FundHolding::create(['account_id' => $accountA->id, 'fund_id' => $fundB->id, 'units' => '1']);
        FundHolding::create(['account_id' => $accountB->id, 'fund_id' => $fundA->id, 'units' => '1']);

        $this->assertSame(3, FundHolding::count());
    }

    public function test_the_account_and_fund_pair_must_be_unique(): void
    {
        $account = Account::factory()->create();
        $fund = Fund::factory()->create();

        FundHolding::create(['account_id' => $account->id, 'fund_id' => $fund->id, 'units' => '1']);

        $this->expectException(UniqueConstraintViolationException::class);

        FundHolding::create(['account_id' => $account->id, 'fund_id' => $fund->id, 'units' => '2']);
    }
}