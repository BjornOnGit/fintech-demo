<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

class FundNav extends Model
{
    use HasUuids;

    protected $fillable = [
        'fund_id',
        'nav_date',
        'nav_per_unit',
    ];

    protected function casts(): array
    {
        return [
            'nav_date' => 'date',
            'nav_per_unit' => 'decimal:6',
        ];
    }
}