<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\FundOrder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class FundOrderModelTest extends TestCase
{
    use RefreshDatabase;

    public function test_factory_creates_a_pending_subscription(): void
    {
        $order = FundOrder::factory()->create();

        $order = $order->fresh();

        $this->assertTrue(Str::isUuid($order->id));
        $this->assertTrue(Str::isUuid($order->account_id));
        $this->assertTrue(Str::isUuid($order->fund_id));
        $this->assertSame(FundOrder::TYPE_SUBSCRIPTION, $order->type);
        $this->assertSame(FundOrder::STATUS_PENDING, $order->status);
        $this->assertSame(100000, $order->amount_minor);
        $this->assertNull($order->units);
        $this->assertNotNull($order->order_date);
    }

    public function test_a_redemption_stores_units_and_no_amount(): void
    {
        $order = FundOrder::factory()->create([
            'type' => FundOrder::TYPE_REDEMPTION,
            'amount_minor' => null,
            'units' => '10.5',
        ]);

        $order = $order->fresh();

        $this->assertNull($order->amount_minor);
        $this->assertSame('10.500000', $order->units);
    }

    public function test_reference_must_be_unique(): void
    {
        FundOrder::factory()->create(['reference' => 'order-1']);

        $this->expectException(UniqueConstraintViolationException::class);

        FundOrder::factory()->create(['reference' => 'order-1']);
    }

    public function test_account_id_must_point_to_a_real_account(): void
    {
        $this->expectException(\Illuminate\Database\QueryException::class);

        FundOrder::factory()->create(['account_id' => (string) Str::uuid()]);
    }
}