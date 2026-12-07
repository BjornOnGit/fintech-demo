<?php

namespace Tests\Feature;

use App\Models\FundOrder;
use App\Models\FundUnitEntry;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Tests\TestCase;

class FundUnitEntryTest extends TestCase
{
    use RefreshDatabase;

    public function test_stores_a_positive_and_a_negative_entry(): void
    {
        $order = FundOrder::factory()->create();

        $plus = FundUnitEntry::create([
            'order_id' => $order->id,
            'account_id' => $order->account_id,
            'fund_id' => $order->fund_id,
            'units_delta' => '10.5',
        ])->fresh();

        $minus = FundUnitEntry::create([
            'order_id' => $order->id,
            'account_id' => $order->account_id,
            'fund_id' => $order->fund_id,
            'units_delta' => '-4.25',
        ])->fresh();

        $this->assertSame(2, FundUnitEntry::count());
        $this->assertTrue(Str::isUuid($plus->id));
        $this->assertSame('10.500000', $plus->units_delta);
        $this->assertSame('-4.250000', $minus->units_delta);
    }

    public function test_created_at_is_set_and_there_is_no_updated_at(): void
    {
        $order = FundOrder::factory()->create();

        $entry = FundUnitEntry::create([
            'order_id' => $order->id,
            'account_id' => $order->account_id,
            'fund_id' => $order->fund_id,
            'units_delta' => '1',
        ])->fresh();

        $this->assertNotNull($entry->created_at);
        $this->assertFalse(Schema::hasColumn('fund_unit_entries', 'updated_at'));
    }

    public function test_order_id_must_point_to_a_real_order(): void
    {
        $order = FundOrder::factory()->create();

        $this->expectException(QueryException::class);

        FundUnitEntry::create([
            'order_id' => (string) Str::uuid(),
            'account_id' => $order->account_id,
            'fund_id' => $order->fund_id,
            'units_delta' => '1',
        ]);
    }
}