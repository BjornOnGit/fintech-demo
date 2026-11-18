<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Account extends Model
{
    use HasFactory, HasUuids;

    protected $fillable = [
        'owner_ref',
        'currency',
        'balance_minor',
        'is_system',
        'allow_negative',
    ];

    protected function casts(): array
    {
        return [
            'balance_minor' => 'integer',
            'is_system' => 'boolean',
            'allow_negative' => 'boolean',
        ];
    }

    public function ledgerEntries(): HasMany
    {
        return $this->hasMany(LedgerEntry::class);
    }
}