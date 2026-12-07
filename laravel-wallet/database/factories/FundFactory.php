<?php

namespace Database\Factories;

use App\Models\Fund;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<Fund>
 */
class FundFactory extends Factory
{
    protected $model = Fund::class;

    public function definition(): array
    {
        return [
            'code' => fake()->unique()->bothify('FUND-????-####'),
            'name' => fake()->words(3, true),
            'cutoff_time' => '14:00:00',
            'status' => Fund::STATUS_ACTIVE,
        ];
    }
}