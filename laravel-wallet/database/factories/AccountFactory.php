<?php

namespace Database\Factories;

use App\Models\Account;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<Account>
 */
class AccountFactory extends Factory
{
    protected $model = Account::class;

    public function definition(): array
    {
        return [
            'owner_ref' => fake()->numerify('080########'),
            'currency' => 'NGN',
            'balance_minor' => 0,
            'is_system' => false,
            'allow_negative' => false,
        ];
    }
}