<?php

namespace Tests\Feature;

use App\Models\Fund;
use Database\Seeders\FundSeeder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class FundSeederTest extends TestCase
{
    use RefreshDatabase;

    public function test_seeding_twice_leaves_exactly_one_fund(): void
    {
        $this->seed(FundSeeder::class);
        $this->seed(FundSeeder::class);

        $this->assertSame(1, Fund::count());
    }

    public function test_seeded_fund_has_the_expected_values(): void
    {
        $this->seed(FundSeeder::class);

        $fund = Fund::where('code', 'DEMO-MMF')->firstOrFail();

        $this->assertTrue(Str::isUuid($fund->id));
        $this->assertSame('Demo Money Market Fund', $fund->name);
        $this->assertSame('14:00:00', $fund->cutoff_time);
        $this->assertSame(Fund::STATUS_ACTIVE, $fund->status);
    }

    public function test_status_defaults_to_active(): void
    {
        $fund = Fund::create([
            'code' => 'OTHER',
            'name' => 'Other Fund',
            'cutoff_time' => '12:00:00',
        ]);

        $this->assertSame(Fund::STATUS_ACTIVE, $fund->fresh()->status);
    }

    public function test_fund_code_must_be_unique(): void
    {
        Fund::create(['code' => 'DUP', 'name' => 'First', 'cutoff_time' => '14:00:00']);

        $this->expectException(UniqueConstraintViolationException::class);

        Fund::create(['code' => 'DUP', 'name' => 'Second', 'cutoff_time' => '14:00:00']);
    }
}