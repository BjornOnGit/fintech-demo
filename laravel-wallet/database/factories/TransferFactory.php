<?php

namespace Database\Factories;

use App\Models\Account;
use App\Models\Transfer;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Support\Str;

/**
 * @extends Factory<Transfer>
 */
class TransferFactory extends Factory
{
    protected $model = Transfer::class;

    public function definition(): array
    {
        return [
            'reference' => (string) Str::uuid(),
            'type' => Transfer::TYPE_INTERNAL,
            'status' => Transfer::STATUS_PENDING,
            'from_account_id' => Account::factory(),
            'to_account_id' => Account::factory(),
            'amount_minor' => 1000,
            'meta' => null,
        ];
    }
}