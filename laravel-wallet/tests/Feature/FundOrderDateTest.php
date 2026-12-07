<?php

namespace Tests\Feature;

use App\Models\Fund;
use App\Services\FundService;
use Carbon\Carbon;
use Tests\TestCase;

class FundOrderDateTest extends TestCase
{
    private function orderDate(string $cutoff, string $now): string
    {
        $fund = Fund::factory()->make(['cutoff_time' => $cutoff]);

        return app(FundService::class)->orderDateFor($fund, Carbon::parse($now))->toDateString();
    }

    public function test_one_minute_before_the_cutoff_is_today(): void
    {
        $this->assertSame('2026-12-01', $this->orderDate('14:00:00', '2026-12-01 13:59:00'));
    }

    public function test_the_last_second_before_the_cutoff_is_today(): void
    {
        $this->assertSame('2026-12-01', $this->orderDate('14:00:00', '2026-12-01 13:59:59'));
    }

    public function test_exactly_at_the_cutoff_is_tomorrow(): void
    {
        $this->assertSame('2026-12-02', $this->orderDate('14:00:00', '2026-12-01 14:00:00'));
    }

    public function test_after_the_cutoff_is_tomorrow(): void
    {
        $this->assertSame('2026-12-02', $this->orderDate('14:00:00', '2026-12-01 23:59:59'));
    }

    public function test_midnight_is_today(): void
    {
        $this->assertSame('2026-12-01', $this->orderDate('14:00:00', '2026-12-01 00:00:00'));
    }

    public function test_tomorrow_rolls_over_a_month_and_year_end(): void
    {
        $this->assertSame('2027-01-01', $this->orderDate('14:00:00', '2026-12-31 15:00:00'));
    }

    public function test_it_uses_the_fund_cutoff_not_a_fixed_hour(): void
    {
        $this->assertSame('2026-12-01', $this->orderDate('09:30:00', '2026-12-01 09:29:00'));
        $this->assertSame('2026-12-02', $this->orderDate('09:30:00', '2026-12-01 09:30:00'));
    }
}