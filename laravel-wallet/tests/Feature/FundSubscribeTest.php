<?php

namespace Tests\Feature;

use App\Jobs\SendTransactionNotification;
use App\Models\Account;
use App\Models\Fund;
use App\Models\FundOrder;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use App\Services\FundService;
use Carbon\Carbon;
use Database\Seeders\FundSeeder;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;

class FundSubscribeTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        $this->seed(SystemAccountsSeeder::class);
        $this->seed(FundSeeder::class);
    }

    private function pool(): Account
    {
        return Account::where('owner_ref', SystemAccountsSeeder::FUND_POOL)->firstOrFail();
    }

    private function fund(): Fund
    {
        return Fund::where('code', FundSeeder::DEMO_FUND_CODE)->firstOrFail();
    }

    public function test_subscribing_debits_the_user_credits_the_pool_and_creates_a_pending_order(): void
    {
        $this->travelTo(Carbon::parse('2026-12-01 13:00:00'));
        $user = Account::factory()->create(['balance_minor' => 500000]);

        $order = app(FundService::class)->subscribe($user, 'DEMO-MMF', 100000, 'sub-1');

        $this->assertSame(400000, $user->fresh()->balance_minor);
        $this->assertSame(100000, $this->pool()->balance_minor);

        $order = $order->fresh();
        $this->assertSame('sub-1', $order->reference);
        $this->assertSame($user->id, $order->account_id);
        $this->assertSame($this->fund()->id, $order->fund_id);
        $this->assertSame(FundOrder::TYPE_SUBSCRIPTION, $order->type);
        $this->assertSame(FundOrder::STATUS_PENDING, $order->status);
        $this->assertSame(100000, $order->amount_minor);
        $this->assertNull($order->units);
        $this->assertSame('2026-12-01', $order->order_date->toDateString());

        $transfer = Transfer::where('reference', 'sub-1')->firstOrFail();
        $this->assertSame(Transfer::TYPE_FUND_SUBSCRIPTION, $transfer->type);
        $this->assertSame(Transfer::STATUS_SUCCESS, $transfer->status);
        $this->assertSame($user->id, $transfer->from_account_id);
        $this->assertSame($this->pool()->id, $transfer->to_account_id);
        $this->assertSame(100000, $transfer->amount_minor);
        $this->assertSame(2, LedgerEntry::where('transfer_id', $transfer->id)->count());
    }

    public function test_an_order_placed_at_the_cutoff_is_dated_tomorrow(): void
    {
        $this->travelTo(Carbon::parse('2026-12-01 14:00:00'));
        $user = Account::factory()->create(['balance_minor' => 500000]);

        $order = app(FundService::class)->subscribe($user, 'DEMO-MMF', 100000, 'sub-2');

        $this->assertSame('2026-12-02', $order->fresh()->order_date->toDateString());
    }

    public function test_the_notification_is_dispatched_once_after_the_subscription(): void
    {
        Queue::fake();
        $user = Account::factory()->create(['balance_minor' => 500000]);

        app(FundService::class)->subscribe($user, 'DEMO-MMF', 100000, 'sub-3');

        Queue::assertPushed(SendTransactionNotification::class, 1);
    }

    public function test_a_failed_order_insert_rolls_back_the_whole_subscription(): void
    {
        $user = Account::factory()->create(['balance_minor' => 500000]);
        FundOrder::factory()->create(['reference' => 'dup', 'fund_id' => $this->fund()->id]);

        try {
            app(FundService::class)->subscribe($user, 'DEMO-MMF', 100000, 'dup');
            $this->fail('Expected the duplicate order reference to throw.');
        } catch (UniqueConstraintViolationException $e) {
            // expected
        }

        $this->assertSame(500000, $user->fresh()->balance_minor);
        $this->assertSame(0, $this->pool()->balance_minor);
        $this->assertSame(0, Transfer::count());
        $this->assertSame(0, LedgerEntry::count());
    }
}