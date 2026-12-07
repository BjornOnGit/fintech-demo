<?php

namespace Tests\Feature;

use App\Exceptions\FundInactiveException;
use App\Exceptions\FundNotFoundException;
use App\Exceptions\InsufficientFundsException;
use App\Models\Account;
use App\Models\Fund;
use App\Models\FundOrder;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use App\Services\FundService;
use Database\Seeders\FundSeeder;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use InvalidArgumentException;
use Tests\TestCase;
use Throwable;

class FundSubscribeGuardsTest extends TestCase
{
    use RefreshDatabase;

    private Account $user;

    protected function setUp(): void
    {
        parent::setUp();

        Queue::fake();
        $this->seed(SystemAccountsSeeder::class);
        $this->seed(FundSeeder::class);

        $this->user = Account::factory()->create(['balance_minor' => 500000]);
    }

    private function subscribe(string $fundCode, int $amount): FundOrder
    {
        return app(FundService::class)->subscribe($this->user, $fundCode, $amount, 'sub-guard');
    }

    private function assertRejectedWithNothingWritten(string $exception, string $fundCode, int $amount, int $expectedBalance = 500000): void
    {
        try {
            $this->subscribe($fundCode, $amount);
        } catch (Throwable $e) {
            $this->assertInstanceOf($exception, $e);

            $this->assertSame($expectedBalance, $this->user->fresh()->balance_minor);
            $this->assertSame(0, Account::where('owner_ref', SystemAccountsSeeder::FUND_POOL)->value('balance_minor'));
            $this->assertSame(0, Transfer::count());
            $this->assertSame(0, LedgerEntry::count());
            $this->assertSame(0, FundOrder::count());
            Queue::assertNothingPushed();

            return;
        }

        $this->fail("Expected {$exception} to be thrown.");
    }

    public function test_an_unknown_fund_is_rejected(): void
    {
        $this->assertRejectedWithNothingWritten(FundNotFoundException::class, 'NOPE', 100000);
    }

    public function test_an_inactive_fund_is_rejected(): void
    {
        Fund::where('code', 'DEMO-MMF')->update(['status' => Fund::STATUS_INACTIVE]);

        $this->assertRejectedWithNothingWritten(FundInactiveException::class, 'DEMO-MMF', 100000);
    }

    public function test_a_zero_amount_is_rejected(): void
    {
        $this->assertRejectedWithNothingWritten(InvalidArgumentException::class, 'DEMO-MMF', 0);
    }

    public function test_a_negative_amount_is_rejected(): void
    {
        $this->assertRejectedWithNothingWritten(InvalidArgumentException::class, 'DEMO-MMF', -5);
    }

    public function test_insufficient_funds_is_rejected(): void
    {
        $this->user->update(['balance_minor' => 50000]);

        $this->assertRejectedWithNothingWritten(InsufficientFundsException::class, 'DEMO-MMF', 100000, 50000);
    }

    public function test_subscribing_the_exact_balance_is_allowed(): void
    {
        $this->user->update(['balance_minor' => 100000]);

        $this->subscribe('DEMO-MMF', 100000);

        $this->assertSame(0, $this->user->fresh()->balance_minor);
        $this->assertSame(1, FundOrder::count());
    }
}