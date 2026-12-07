<?php

namespace Database\Seeders;

use App\Models\Fund;
use Illuminate\Database\Seeder;

class FundSeeder extends Seeder
{
    public const DEMO_FUND_CODE = 'DEMO-MMF';

    public function run(): void
    {
        Fund::updateOrCreate(
            ['code' => self::DEMO_FUND_CODE],
            [
                'name' => 'Demo Money Market Fund',
                'cutoff_time' => '14:00:00',
                'status' => Fund::STATUS_ACTIVE,
            ],
        );
    }
}