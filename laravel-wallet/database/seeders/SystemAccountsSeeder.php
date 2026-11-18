<?php

namespace Database\Seeders;

use App\Models\Account;
use Illuminate\Database\Seeder;

class SystemAccountsSeeder extends Seeder
{
    public const FUNDING_CLEARING = 'FUNDING_CLEARING';
    public const FUND_POOL = 'FUND_POOL';

    public function run(): void
    {
        Account::updateOrCreate(
            ['owner_ref' => self::FUNDING_CLEARING, 'is_system' => true],
            ['allow_negative' => true],
        );

        Account::updateOrCreate(
            ['owner_ref' => self::FUND_POOL, 'is_system' => true],
            ['allow_negative' => false],
        );
    }
}