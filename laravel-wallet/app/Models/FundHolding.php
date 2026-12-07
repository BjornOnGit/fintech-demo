<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

class FundHolding extends Model
{
    use HasUuids;

    protected $fillable = [
        'account_id',
        'fund_id',
        'units',
    ];

    protected function casts(): array
    {
        return [
            'units' => 'decimal:6',
        ];
    }
}