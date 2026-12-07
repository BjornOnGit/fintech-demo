<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\Fund;
use App\Models\FundHolding;
use App\Models\FundNav;
use App\Models\FundOrder;
use App\Models\FundUnitEntry;
use App\Services\FundService;
use Database\Seeders\FundSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use RuntimeException;
use Tests\TestCase;

class FundPricingTest extends TestCase
{
    use RefreshDatabase;

    private Fund $fund;

    private Account $user;

    protected function setUp(): void
    {
        parent::setUp();

        $this->seed(FundSeeder::class);
        $this->fund = Fund::where('code', 'DEMO-MMF')->firstOrFail();
        $this->user = Account::factory()->create();
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function order(array $overrides = []): FundOrder
    {
        return FundOrder::factory()->create(array_merge([
            'fund_id' => $this->fund->id,
            'account_id' => $this->user->id,
            'type' => FundOrder::TYPE_SUBSCRIPTION,
            'amount_minor' => 100000,
            'order_date' => '2026-12-01',
        ], $overrides));
    }

    private function nav(string $date, string $value, ?Fund $fund = null): FundNav
    {
        return FundNav::create([
            'fund_id' => ($fund ?? $this->fund)->id,
            'nav_date' => $date,
            'nav_per_unit' => $value,
        ]);
    }

    private function price(string $date = '2026-12-01', ?Fund $fund = null): int
    {
        return app(FundService::class)->priceOrders($fund ?? $this->fund, $date);
    }

    public function test_prices_100000_kobo_at_a_nav_of_12_5(): void
    {
        $order = $this->order();
        $this->nav('2026-12-01', '12.5');

        $this->assertSame(1, $this->price());

        $order = $order->fresh();
        $this->assertSame('8000.000000', $order->units);
        $this->assertSame(FundOrder::STATUS_SETTLED, $order->status);

        $entry = FundUnitEntry::where('order_id', $order->id)->firstOrFail();
        $this->assertSame($this->user->id, $entry->account_id);
        $this->assertSame($this->fund->id, $entry->fund_id);
        $this->assertSame('8000.000000', $entry->units_delta);

        $holding = FundHolding::where('account_id', $this->user->id)->where('fund_id', $this->fund->id)->firstOrFail();
        $this->assertSame('8000.000000', $holding->units);
    }

    public function test_units_are_truncated_not_rounded(): void
    {
        $order = $this->order(['amount_minor' => 200000]);
        $this->nav('2026-12-01', '3');

        $this->price();

        // 200000 / 3 = 66666.666666666..., rounding would give 66666.666667.
        $this->assertSame('66666.666666', $order->fresh()->units);
    }

    public function test_prices_orders_up_to_the_nav_date_and_leaves_later_ones_pending(): void
    {
        $earlier = $this->order(['order_date' => '2026-11-30']);
        $same = $this->order(['order_date' => '2026-12-01']);
        $later = $this->order(['order_date' => '2026-12-02']);
        $this->nav('2026-12-01', '12.5');

        $this->assertSame(2, $this->price());

        $this->assertSame(FundOrder::STATUS_SETTLED, $earlier->fresh()->status);
        $this->assertSame(FundOrder::STATUS_SETTLED, $same->fresh()->status);
        $this->assertSame(FundOrder::STATUS_PENDING, $later->fresh()->status);
        $this->assertNull($later->fresh()->units);
    }

    public function test_skips_settled_failed_and_redemption_orders(): void
    {
        $settled = $this->order(['status' => FundOrder::STATUS_SETTLED, 'units' => '1']);
        $failed = $this->order(['status' => FundOrder::STATUS_FAILED]);
        $redemption = $this->order([
            'type' => FundOrder::TYPE_REDEMPTION,
            'amount_minor' => null,
            'units' => '5',
        ]);
        $pending = $this->order();
        $this->nav('2026-12-01', '12.5');

        $this->assertSame(1, $this->price());

        $this->assertSame('1.000000', $settled->fresh()->units);
        $this->assertNull($failed->fresh()->units);
        $this->assertSame(FundOrder::STATUS_FAILED, $failed->fresh()->status);
        $this->assertSame(FundOrder::STATUS_PENDING, $redemption->fresh()->status);
        $this->assertSame('5.000000', $redemption->fresh()->units);
        $this->assertSame(FundOrder::STATUS_SETTLED, $pending->fresh()->status);
        $this->assertSame(1, FundUnitEntry::count());
    }

    public function test_only_prices_orders_of_the_given_fund(): void
    {
        $other = Fund::factory()->create(['code' => 'OTHER']);
        $mine = $this->order();
        $theirs = $this->order(['fund_id' => $other->id]);
        $this->nav('2026-12-01', '12.5');

        $this->assertSame(1, $this->price());

        $this->assertSame(FundOrder::STATUS_SETTLED, $mine->fresh()->status);
        $this->assertSame(FundOrder::STATUS_PENDING, $theirs->fresh()->status);
    }

    public function test_holdings_add_up_and_stay_one_row_per_account_and_fund(): void
    {
        FundHolding::create(['account_id' => $this->user->id, 'fund_id' => $this->fund->id, 'units' => '5']);
        $this->order(['amount_minor' => 100000]);
        $this->order(['amount_minor' => 50000]);
        $this->nav('2026-12-01', '12.5');

        $this->assertSame(2, $this->price());

        // 5 + 8000 + 4000
        $this->assertSame(1, FundHolding::count());
        $this->assertSame('12005.000000', FundHolding::firstOrFail()->units);
        $this->assertSame(2, FundUnitEntry::count());
    }

    public function test_different_accounts_get_separate_holdings(): void
    {
        $second = Account::factory()->create();
        $this->order();
        $this->order(['account_id' => $second->id, 'amount_minor' => 25000]);
        $this->nav('2026-12-01', '12.5');

        $this->price();

        $this->assertSame(2, FundHolding::count());
        $this->assertSame('8000.000000', FundHolding::where('account_id', $this->user->id)->firstOrFail()->units);
        $this->assertSame('2000.000000', FundHolding::where('account_id', $second->id)->firstOrFail()->units);
    }

    public function test_throws_when_no_nav_exists_for_the_date_and_changes_nothing(): void
    {
        $order = $this->order();
        $this->nav('2026-11-30', '12.5');

        try {
            $this->price('2026-12-01');
            $this->fail('Expected a RuntimeException.');
        } catch (RuntimeException $e) {
            $this->assertStringContainsString('DEMO-MMF', $e->getMessage());
        }

        $this->assertSame(FundOrder::STATUS_PENDING, $order->fresh()->status);
        $this->assertSame(0, FundUnitEntry::count());
        $this->assertSame(0, FundHolding::count());
    }

    public function test_returns_zero_when_nothing_is_pending(): void
    {
        $this->nav('2026-12-01', '12.5');

        $this->assertSame(0, $this->price());
    }
}