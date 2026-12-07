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
use Tests\TestCase;

class FundPricingIdempotencyTest extends TestCase
{
    use RefreshDatabase;

    private Fund $fund;

    private Account $user;

    private FundNav $nav;

    protected function setUp(): void
    {
        parent::setUp();

        $this->seed(FundSeeder::class);
        $this->fund = Fund::where('code', 'DEMO-MMF')->firstOrFail();
        $this->user = Account::factory()->create();
        $this->nav = FundNav::create([
            'fund_id' => $this->fund->id,
            'nav_date' => '2026-12-01',
            'nav_per_unit' => '12.5',
        ]);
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

    private function holdingUnits(): string
    {
        return FundHolding::where('account_id', $this->user->id)
            ->where('fund_id', $this->fund->id)
            ->firstOrFail()
            ->units;
    }

    public function test_pricing_twice_leaves_everything_unchanged_the_second_time(): void
    {
        $order = $this->order();
        $service = app(FundService::class);

        $this->assertSame(1, $service->priceOrders($this->fund, '2026-12-01'));

        $this->assertSame('8000.000000', $this->holdingUnits());
        $this->assertSame(1, FundUnitEntry::count());

        $this->assertSame(0, $service->priceOrders($this->fund, '2026-12-01'));

        $this->assertSame('8000.000000', $this->holdingUnits());
        $this->assertSame(1, FundUnitEntry::count());
        $this->assertSame(1, FundHolding::count());
        $this->assertSame('8000.000000', $order->fresh()->units);
        $this->assertSame(FundOrder::STATUS_SETTLED, $order->fresh()->status);
    }

    public function test_a_later_run_prices_only_the_new_orders(): void
    {
        $this->order();
        $service = app(FundService::class);

        $service->priceOrders($this->fund, '2026-12-01');

        $this->order(['amount_minor' => 50000]);

        $this->assertSame(1, $service->priceOrders($this->fund, '2026-12-01'));

        // 8000 from the first run + 4000 from the second.
        $this->assertSame('12000.000000', $this->holdingUnits());
        $this->assertSame(2, FundUnitEntry::count());
    }

    public function test_an_order_settled_by_someone_else_is_skipped_even_if_our_copy_is_stale(): void
    {
        $this->order();
        $stale = FundOrder::firstOrFail();
        $service = app(FundService::class);

        // The first caller prices it for real...
        $this->assertSame(1, $service->priceOrders($this->fund, '2026-12-01'));

        // ...and a second caller that still holds the old "pending" copy must do nothing.
        $this->assertSame(FundOrder::STATUS_PENDING, $stale->status);
        $this->assertFalse($service->priceOrder($stale, $this->nav));

        $this->assertSame('8000.000000', $this->holdingUnits());
        $this->assertSame(1, FundUnitEntry::count());
    }

    public function test_pricing_one_order_directly_works_once_and_only_once(): void
    {
        $order = $this->order();
        $service = app(FundService::class);

        $this->assertTrue($service->priceOrder($order, $this->nav));
        $this->assertFalse($service->priceOrder($order, $this->nav));

        $this->assertSame('8000.000000', $this->holdingUnits());
        $this->assertSame(1, FundUnitEntry::count());
        $this->assertSame('8000.000000', $order->fresh()->units);
    }

    public function test_priceOrder_refuses_orders_that_do_not_belong_to_this_nav(): void
    {
        $service = app(FundService::class);
        $other = Fund::factory()->create(['code' => 'OTHER']);

        $otherFund = $this->order(['fund_id' => $other->id]);
        $tooLate = $this->order(['order_date' => '2026-12-02']);
        $redemption = $this->order([
            'type' => FundOrder::TYPE_REDEMPTION,
            'amount_minor' => null,
            'units' => '5',
        ]);

        $this->assertFalse($service->priceOrder($otherFund, $this->nav));
        $this->assertFalse($service->priceOrder($tooLate, $this->nav));
        $this->assertFalse($service->priceOrder($redemption, $this->nav));

        $this->assertSame(0, FundUnitEntry::count());
        $this->assertSame(0, FundHolding::count());
        $this->assertSame(FundOrder::STATUS_PENDING, $otherFund->fresh()->status);
        $this->assertSame(FundOrder::STATUS_PENDING, $tooLate->fresh()->status);
        $this->assertSame(FundOrder::STATUS_PENDING, $redemption->fresh()->status);
    }
}