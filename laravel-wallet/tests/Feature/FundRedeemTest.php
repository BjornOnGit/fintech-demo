<?php

namespace Tests\Feature;

use App\Exceptions\FundNotFoundException;
use App\Exceptions\InsufficientUnitsException;
use App\Models\Account;
use App\Models\Fund;
use App\Models\FundHolding;
use App\Models\FundOrder;
use App\Models\FundUnitEntry;
use App\Models\Transfer;
use App\Services\FundService;
use Carbon\Carbon;
use Database\Seeders\FundSeeder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use InvalidArgumentException;
use Tests\TestCase;
use Throwable;

class FundRedeemTest extends TestCase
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

    private function holding(string $units, ?Account $account = null, ?Fund $fund = null): FundHolding
    {
        return FundHolding::create([
            'account_id' => ($account ?? $this->user)->id,
            'fund_id' => ($fund ?? $this->fund)->id,
            'units' => $units,
        ]);
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function redemptionOrder(string $units, array $overrides = []): FundOrder
    {
        return FundOrder::factory()->create(array_merge([
            'account_id' => $this->user->id,
            'fund_id' => $this->fund->id,
            'type' => FundOrder::TYPE_REDEMPTION,
            'amount_minor' => null,
            'units' => $units,
            'status' => FundOrder::STATUS_PENDING,
        ], $overrides));
    }

    private function redeem(string $units, string $reference = 'red-1', string $code = 'DEMO-MMF'): FundOrder
    {
        return app(FundService::class)->redeem($this->user, $code, $units, $reference);
    }

    private function assertRejected(string $exception, string $units, string $reference = 'red-1'): void
    {
        try {
            $this->redeem($units, $reference);
        } catch (Throwable $e) {
            $this->assertInstanceOf($exception, $e);
            $this->assertSame(0, FundOrder::where('reference', $reference)->count());

            return;
        }

        $this->fail("Expected {$exception} to be thrown for units {$units}.");
    }

    public function test_creates_a_pending_redemption_and_moves_nothing(): void
    {
        $this->travelTo(Carbon::parse('2026-12-01 13:00:00'));
        $this->holding('100');

        $order = $this->redeem('40.5')->fresh();

        $this->assertSame('red-1', $order->reference);
        $this->assertSame($this->user->id, $order->account_id);
        $this->assertSame($this->fund->id, $order->fund_id);
        $this->assertSame(FundOrder::TYPE_REDEMPTION, $order->type);
        $this->assertSame(FundOrder::STATUS_PENDING, $order->status);
        $this->assertSame('40.500000', $order->units);
        $this->assertNull($order->amount_minor);
        $this->assertSame('2026-12-01', $order->order_date->toDateString());

        // Nothing moves until the order is priced.
        $this->assertSame('100.000000', FundHolding::firstOrFail()->units);
        $this->assertSame(0, FundUnitEntry::count());
        $this->assertSame(0, Transfer::count());
    }

    public function test_an_order_placed_at_the_cutoff_is_dated_tomorrow(): void
    {
        $this->travelTo(Carbon::parse('2026-12-01 14:00:00'));
        $this->holding('100');

        $this->assertSame('2026-12-02', $this->redeem('1')->fresh()->order_date->toDateString());
    }

    public function test_redeeming_exactly_the_available_units_is_allowed(): void
    {
        $this->holding('100');

        $this->assertSame('100.000000', $this->redeem('100')->fresh()->units);
    }

    public function test_over_redemption_is_rejected(): void
    {
        $this->holding('100');

        $this->assertRejected(InsufficientUnitsException::class, '100.000001');
    }

    public function test_redeeming_without_any_holding_is_rejected_even_with_a_pending_subscription(): void
    {
        FundOrder::factory()->create([
            'account_id' => $this->user->id,
            'fund_id' => $this->fund->id,
            'type' => FundOrder::TYPE_SUBSCRIPTION,
            'amount_minor' => 100000,
        ]);

        $this->assertRejected(InsufficientUnitsException::class, '1');
    }

    public function test_pending_redemptions_reduce_what_is_available(): void
    {
        $this->holding('100');
        $this->redemptionOrder('60');

        $this->redeem('40', 'red-a');

        $this->assertRejected(InsufficientUnitsException::class, '0.000001', 'red-b');
    }

    public function test_settled_and_failed_redemptions_do_not_count_as_pending(): void
    {
        $this->holding('100');
        $this->redemptionOrder('30', ['status' => FundOrder::STATUS_SETTLED]);
        $this->redemptionOrder('30', ['status' => FundOrder::STATUS_FAILED]);
        $this->redemptionOrder('60');

        $this->redeem('40', 'red-a');

        $this->assertRejected(InsufficientUnitsException::class, '0.000001', 'red-b');
    }

    public function test_other_accounts_and_other_funds_do_not_reduce_what_is_available(): void
    {
        $other = Fund::factory()->create(['code' => 'OTHER']);
        $someoneElse = Account::factory()->create();

        $this->holding('100');
        $this->redemptionOrder('100', ['account_id' => $someoneElse->id]);
        $this->redemptionOrder('100', ['fund_id' => $other->id]);

        $this->assertSame('100.000000', $this->redeem('100')->fresh()->units);
    }

    public function test_rejects_invalid_units(): void
    {
        $this->holding('100');

        foreach (['0', '0.000000', '-1', '1.1234567', 'abc', '1e3', '', ' 5', '5 ', '1,5', '1234567890123456789'] as $units) {
            $this->assertRejected(InvalidArgumentException::class, $units);
        }
    }

    public function test_an_unknown_fund_is_rejected(): void
    {
        $this->holding('100');

        try {
            $this->redeem('1', 'red-1', 'NOPE');
            $this->fail('Expected FundNotFoundException.');
        } catch (FundNotFoundException $e) {
            $this->assertSame(0, FundOrder::count());
        }
    }

    public function test_redemption_is_allowed_from_an_inactive_fund(): void
    {
        $this->holding('100');
        $this->fund->update(['status' => Fund::STATUS_INACTIVE]);

        $this->assertSame(FundOrder::STATUS_PENDING, $this->redeem('10')->fresh()->status);
    }

    public function test_a_reused_reference_is_rejected_and_creates_nothing_new(): void
    {
        $this->holding('100');
        $this->redeem('10', 'red-dup');

        try {
            $this->redeem('10', 'red-dup');
            $this->fail('Expected a unique violation.');
        } catch (UniqueConstraintViolationException $e) {
            $this->assertSame(1, FundOrder::where('reference', 'red-dup')->count());
        }
    }
}