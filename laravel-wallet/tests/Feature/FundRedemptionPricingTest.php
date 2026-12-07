<?php

namespace Tests\Feature;

use App\Jobs\SendTransactionNotification;
use App\Models\Account;
use App\Models\Fund;
use App\Models\FundHolding;
use App\Models\FundNav;
use App\Models\FundOrder;
use App\Models\FundUnitEntry;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use App\Services\FundService;
use Database\Seeders\FundSeeder;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;

class FundRedemptionPricingTest extends TestCase
{
    use RefreshDatabase;

    private Fund $fund;

    private Account $user;

    private Account $pool;

    private FundNav $nav;

    protected function setUp(): void
    {
        parent::setUp();

        Queue::fake();
        $this->seed(SystemAccountsSeeder::class);
        $this->seed(FundSeeder::class);

        $this->fund = Fund::where('code', 'DEMO-MMF')->firstOrFail();
        $this->user = Account::factory()->create(['balance_minor' => 1000]);
        $this->pool = Account::where('owner_ref', SystemAccountsSeeder::FUND_POOL)->firstOrFail();
        $this->pool->update(['balance_minor' => 1000000]);
        $this->nav = FundNav::create([
            'fund_id' => $this->fund->id,
            'nav_date' => '2026-12-01',
            'nav_per_unit' => '12.5',
        ]);
    }

    private function holding(string $units): FundHolding
    {
        return FundHolding::create([
            'account_id' => $this->user->id,
            'fund_id' => $this->fund->id,
            'units' => $units,
        ]);
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function redemption(string $units, array $overrides = []): FundOrder
    {
        return FundOrder::factory()->create(array_merge([
            'account_id' => $this->user->id,
            'fund_id' => $this->fund->id,
            'type' => FundOrder::TYPE_REDEMPTION,
            'amount_minor' => null,
            'units' => $units,
            'status' => FundOrder::STATUS_PENDING,
            'order_date' => '2026-12-01',
        ], $overrides));
    }

    private function price(): int
    {
        return app(FundService::class)->priceOrders($this->fund, '2026-12-01');
    }

    private function holdingUnits(): string
    {
        return FundHolding::where('account_id', $this->user->id)
            ->where('fund_id', $this->fund->id)
            ->firstOrFail()
            ->units;
    }

    private function assertNothingMoved(string $holdingUnits, int $userBalance = 1000, int $poolBalance = 1000000): void
    {
        $this->assertSame($holdingUnits, $this->holdingUnits());
        $this->assertSame($userBalance, $this->user->fresh()->balance_minor);
        $this->assertSame($poolBalance, $this->pool->fresh()->balance_minor);
        $this->assertSame(0, Transfer::count());
        $this->assertSame(0, LedgerEntry::count());
        $this->assertSame(0, FundUnitEntry::count());
    }

    public function test_pricing_a_redemption_reduces_units_and_credits_the_wallet(): void
    {
        $this->holding('100');
        $order = $this->redemption('40');

        $this->assertSame(1, $this->price());

        $order = $order->fresh();
        $this->assertSame(FundOrder::STATUS_SETTLED, $order->status);
        $this->assertSame('40.000000', $order->units);

        $this->assertSame('60.000000', $this->holdingUnits());

        $entry = FundUnitEntry::where('order_id', $order->id)->firstOrFail();
        $this->assertSame($this->user->id, $entry->account_id);
        $this->assertSame($this->fund->id, $entry->fund_id);
        $this->assertSame('-40.000000', $entry->units_delta);

        // floor(40 x 12.5) = 500 kobo.
        $this->assertSame(1500, $this->user->fresh()->balance_minor);
        $this->assertSame(999500, $this->pool->fresh()->balance_minor);

        $transfer = Transfer::where('reference', 'redemption-' . $order->id)->firstOrFail();
        $this->assertSame(Transfer::TYPE_FUND_REDEMPTION, $transfer->type);
        $this->assertSame(Transfer::STATUS_SUCCESS, $transfer->status);
        $this->assertSame($this->pool->id, $transfer->from_account_id);
        $this->assertSame($this->user->id, $transfer->to_account_id);
        $this->assertSame(500, $transfer->amount_minor);
        $this->assertSame(2, LedgerEntry::where('transfer_id', $transfer->id)->count());

        Queue::assertPushed(SendTransactionNotification::class, 1);
    }

    public function test_the_payout_is_floored_not_rounded(): void
    {
        $this->nav->update(['nav_per_unit' => '2.999999']);
        $this->holding('10');
        $this->redemption('3');

        $this->price();

        // 3 x 2.999999 = 8.999997 kobo: rounding would pay 9.
        $this->assertSame(1008, $this->user->fresh()->balance_minor);
        $this->assertSame(999992, $this->pool->fresh()->balance_minor);
    }

    public function test_subscriptions_and_redemptions_are_priced_in_the_same_run(): void
    {
        $this->holding('100');
        $this->redemption('40');
        FundOrder::factory()->create([
            'account_id' => $this->user->id,
            'fund_id' => $this->fund->id,
            'type' => FundOrder::TYPE_SUBSCRIPTION,
            'amount_minor' => 100000,
            'order_date' => '2026-12-01',
        ]);

        $this->assertSame(2, $this->price());

        // 100 - 40 + 8000
        $this->assertSame('8060.000000', $this->holdingUnits());
        $this->assertSame(1500, $this->user->fresh()->balance_minor);
    }

    public function test_pricing_twice_pays_only_once(): void
    {
        $this->holding('100');
        $this->redemption('40');

        $this->assertSame(1, $this->price());
        $this->assertSame(0, $this->price());

        $this->assertSame('60.000000', $this->holdingUnits());
        $this->assertSame(1500, $this->user->fresh()->balance_minor);
        $this->assertSame(1, Transfer::count());
        $this->assertSame(1, FundUnitEntry::count());
    }

    public function test_a_stale_copy_of_a_settled_redemption_is_skipped(): void
    {
        $this->holding('100');
        $this->redemption('40');
        $stale = FundOrder::firstOrFail();

        $this->price();

        $this->assertFalse(app(FundService::class)->priceOrder($stale, $this->nav));

        $this->assertSame('60.000000', $this->holdingUnits());
        $this->assertSame(1500, $this->user->fresh()->balance_minor);
        $this->assertSame(1, Transfer::count());
    }

    public function test_when_the_pool_cannot_pay_the_order_stays_pending_and_nothing_moves(): void
    {
        $this->pool->update(['balance_minor' => 100]);
        $this->holding('100');
        $order = $this->redemption('40');

        // The pool holds 100 kobo, the payout is 500. This must not throw.
        $this->assertSame(0, $this->price());

        $this->assertSame(FundOrder::STATUS_PENDING, $order->fresh()->status);
        $this->assertNothingMoved('100.000000', 1000, 100);

        // Once the pool can pay, the next run settles it.
        $this->pool->update(['balance_minor' => 1000000]);

        $this->assertSame(1, $this->price());
        $this->assertSame(FundOrder::STATUS_SETTLED, $order->fresh()->status);
        $this->assertSame(1500, $this->user->fresh()->balance_minor);
    }

    public function test_a_holding_smaller_than_the_order_leaves_it_pending_and_moves_nothing(): void
    {
        $this->holding('10');
        $order = $this->redemption('40');

        $this->assertSame(0, $this->price());

        $this->assertSame(FundOrder::STATUS_PENDING, $order->fresh()->status);
        $this->assertNothingMoved('10.000000');
    }

    public function test_a_payout_that_floors_to_zero_fails_the_order_and_keeps_the_units(): void
    {
        $this->holding('1');
        $order = $this->redemption('0.000001');

        $this->assertSame(0, $this->price());

        // 0.000001 x 12.5 = 0.0000125 kobo.
        $this->assertSame(FundOrder::STATUS_FAILED, $order->fresh()->status);
        $this->assertNothingMoved('1.000000');
    }

    public function test_later_dated_and_other_fund_redemptions_are_left_alone(): void
    {
        $other = Fund::factory()->create(['code' => 'OTHER']);
        FundHolding::create(['account_id' => $this->user->id, 'fund_id' => $other->id, 'units' => '100']);
        $this->holding('100');

        $later = $this->redemption('10', ['order_date' => '2026-12-02']);
        $theirs = $this->redemption('10', ['fund_id' => $other->id]);

        $this->assertSame(0, $this->price());

        $this->assertSame(FundOrder::STATUS_PENDING, $later->fresh()->status);
        $this->assertSame(FundOrder::STATUS_PENDING, $theirs->fresh()->status);
        $this->assertNothingMoved('100.000000');
    }
}