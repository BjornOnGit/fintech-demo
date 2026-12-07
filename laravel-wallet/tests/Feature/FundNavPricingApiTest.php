<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\Fund;
use App\Models\FundHolding;
use App\Models\FundNav;
use App\Models\FundOrder;
use App\Models\FundUnitEntry;
use Database\Seeders\FundSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

class FundNavPricingApiTest extends TestCase
{
    use RefreshDatabase;

    private const TOKEN = 'secret-service-token';

    private Fund $fund;

    private Account $user;

    protected function setUp(): void
    {
        parent::setUp();

        config(['wallet.service_token' => self::TOKEN]);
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

    /**
     * @param  array<string, mixed>  $body
     */
    private function publish(array $body, bool $authenticated = true, string $code = 'DEMO-MMF'): TestResponse
    {
        return $this->postJson(
            "/api/internal/funds/{$code}/nav",
            $body,
            $authenticated ? ['Authorization' => 'Bearer '.self::TOKEN] : []
        );
    }

    private function holdingUnits(): string
    {
        return FundHolding::where('account_id', $this->user->id)
            ->where('fund_id', $this->fund->id)
            ->firstOrFail()
            ->units;
    }

    public function test_publishing_a_nav_settles_the_pending_order(): void
    {
        $order = $this->order();

        $this->publish(['nav_date' => '2026-12-01', 'nav_per_unit' => '12.5'])->assertCreated();

        $order = $order->fresh();
        $this->assertSame(FundOrder::STATUS_SETTLED, $order->status);
        $this->assertSame('8000.000000', $order->units);
        $this->assertSame('8000.000000', $this->holdingUnits());
        $this->assertSame(1, FundUnitEntry::where('order_id', $order->id)->count());
    }

    public function test_orders_up_to_the_nav_date_settle_and_later_ones_stay_pending(): void
    {
        $earlier = $this->order(['order_date' => '2026-11-30']);
        $same = $this->order(['order_date' => '2026-12-01']);
        $later = $this->order(['order_date' => '2026-12-02']);

        $this->publish(['nav_date' => '2026-12-01', 'nav_per_unit' => '12.5'])->assertCreated();

        $this->assertSame(FundOrder::STATUS_SETTLED, $earlier->fresh()->status);
        $this->assertSame(FundOrder::STATUS_SETTLED, $same->fresh()->status);
        $this->assertSame(FundOrder::STATUS_PENDING, $later->fresh()->status);
        $this->assertSame('16000.000000', $this->holdingUnits());
    }

    public function test_a_second_nav_prices_only_the_orders_that_are_still_pending(): void
    {
        $first = $this->order(['order_date' => '2026-12-01']);
        $this->publish(['nav_date' => '2026-12-01', 'nav_per_unit' => '12.5'])->assertCreated();

        $second = $this->order(['order_date' => '2026-12-02', 'amount_minor' => 50000]);
        $this->publish(['nav_date' => '2026-12-02', 'nav_per_unit' => '10'])->assertCreated();

        // The first order keeps its original price: 100000 / 12.5, not 100000 / 10.
        $this->assertSame('8000.000000', $first->fresh()->units);
        $this->assertSame('5000.000000', $second->fresh()->units);
        $this->assertSame('13000.000000', $this->holdingUnits());
        $this->assertSame(2, FundUnitEntry::count());
    }

    public function test_a_duplicate_nav_returns_409_and_does_not_change_priced_orders(): void
    {
        $order = $this->order();
        $this->publish(['nav_date' => '2026-12-01', 'nav_per_unit' => '12.5'])->assertCreated();

        $this->publish(['nav_date' => '2026-12-01', 'nav_per_unit' => '99'])
            ->assertStatus(409)
            ->assertJson(['code' => 'nav_already_published']);

        $this->assertSame('8000.000000', $order->fresh()->units);
        $this->assertSame('8000.000000', $this->holdingUnits());
        $this->assertSame(1, FundUnitEntry::count());
        $this->assertSame(1, FundNav::count());
    }

    public function test_publishing_a_nav_does_not_price_another_funds_orders(): void
    {
        $other = Fund::factory()->create(['code' => 'OTHER']);
        $mine = $this->order();
        $theirs = $this->order(['fund_id' => $other->id]);

        $this->publish(['nav_date' => '2026-12-01', 'nav_per_unit' => '12.5'])->assertCreated();

        $this->assertSame(FundOrder::STATUS_SETTLED, $mine->fresh()->status);
        $this->assertSame(FundOrder::STATUS_PENDING, $theirs->fresh()->status);
    }

    public function test_an_unauthenticated_request_prices_nothing(): void
    {
        $order = $this->order();

        $this->publish(['nav_date' => '2026-12-01', 'nav_per_unit' => '12.5'], false)->assertStatus(401);

        $this->assertSame(FundOrder::STATUS_PENDING, $order->fresh()->status);
        $this->assertSame(0, FundNav::count());
        $this->assertSame(0, FundUnitEntry::count());
    }

    public function test_an_invalid_request_prices_nothing(): void
    {
        $order = $this->order();

        $this->publish(['nav_date' => '2026-12-01', 'nav_per_unit' => '0'])->assertStatus(422);

        $this->assertSame(FundOrder::STATUS_PENDING, $order->fresh()->status);
        $this->assertSame(0, FundNav::count());
        $this->assertSame(0, FundHolding::count());
    }
}