<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

class FundUnitEntry extends Model
{
    use HasUuids;

    // Append-only: only created_at exists.
    public const UPDATED_AT = null;

    protected $fillable = [
        'order_id',
        'account_id',
        'fund_id',
        'units_delta',
    ];

    protected function casts(): array
    {
        return [
            'units_delta' => 'decimal:6',
        ];
    }
}