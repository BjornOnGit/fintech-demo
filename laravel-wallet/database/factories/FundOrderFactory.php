<?php

namespace Database\Factories;

use App\Models\Account;
use App\Models\Fund;
use App\Models\FundOrder;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Support\Str;

/**
 * @extends Factory<FundOrder>
 */
class FundOrderFactory extends Factory
{
    protected $model = FundOrder::class;

    public function definition(): array
    {
        return [
            'reference' => 'order-' . Str::uuid(),
            'account_id' => Account::factory(),
            'fund_id' => Fund::factory(),
            'type' => FundOrder::TYPE_SUBSCRIPTION,
            'amount_minor' => 100000,
            'units' => null,
            'status' => FundOrder::STATUS_PENDING,
            'order_date' => now()->toDateString(),
        ];
    }
}