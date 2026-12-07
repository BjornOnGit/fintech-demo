<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;

class FundOrder extends Model
{
    use HasFactory, HasUuids;

    public const TYPE_SUBSCRIPTION = 'subscription';
    public const TYPE_REDEMPTION = 'redemption';

    public const STATUS_PENDING = 'pending';
    public const STATUS_SETTLED = 'settled';
    public const STATUS_FAILED = 'failed';

    protected $fillable = [
        'reference',
        'account_id',
        'fund_id',
        'type',
        'amount_minor',
        'units',
        'status',
        'order_date',
    ];

    protected function casts(): array
    {
        return [
            'amount_minor' => 'integer',
            'units' => 'decimal:6',
            'order_date' => 'date',
        ];
    }
}