<?php

namespace Tests\Feature;

use App\Models\Fund;
use App\Models\FundNav;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class FundNavTest extends TestCase
{
    use RefreshDatabase;

    private function makeFund(string $code): Fund
    {
        return Fund::create(['code' => $code, 'name' => $code, 'cutoff_time' => '14:00:00']);
    }

    public function test_stores_a_nav_with_six_decimals(): void
    {
        $fund = $this->makeFund('F1');

        $nav = FundNav::create([
            'fund_id' => $fund->id,
            'nav_date' => '2026-12-01',
            'nav_per_unit' => '12.5',
        ]);

        $nav = $nav->fresh();

        $this->assertTrue(Str::isUuid($nav->id));
        $this->assertSame($fund->id, $nav->fund_id);
        $this->assertSame('2026-12-01', $nav->nav_date->toDateString());
        $this->assertSame('12.500000', $nav->nav_per_unit);
    }

    public function test_same_date_for_different_funds_is_allowed(): void
    {
        $a = $this->makeFund('A');
        $b = $this->makeFund('B');

        FundNav::create(['fund_id' => $a->id, 'nav_date' => '2026-12-01', 'nav_per_unit' => '10']);
        FundNav::create(['fund_id' => $b->id, 'nav_date' => '2026-12-01', 'nav_per_unit' => '11']);

        $this->assertSame(2, FundNav::count());
    }

    public function test_different_dates_for_one_fund_are_allowed(): void
    {
        $fund = $this->makeFund('A');

        FundNav::create(['fund_id' => $fund->id, 'nav_date' => '2026-12-01', 'nav_per_unit' => '10']);
        FundNav::create(['fund_id' => $fund->id, 'nav_date' => '2026-12-02', 'nav_per_unit' => '10.1']);

        $this->assertSame(2, FundNav::count());
    }

    public function test_duplicate_date_for_a_fund_throws(): void
    {
        $fund = $this->makeFund('A');

        FundNav::create(['fund_id' => $fund->id, 'nav_date' => '2026-12-01', 'nav_per_unit' => '10']);

        $this->expectException(UniqueConstraintViolationException::class);

        FundNav::create(['fund_id' => $fund->id, 'nav_date' => '2026-12-01', 'nav_per_unit' => '12']);
    }
}