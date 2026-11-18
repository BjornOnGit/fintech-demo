<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class LedgerEntry extends Model
{
    use HasUuids;

    public const DIRECTION_DEBIT = 'debit';
    public const DIRECTION_CREDIT = 'credit';

    // Append-only table: there is no updated_at column.
    public const UPDATED_AT = null;

    // created_at is stored with microsecond precision so entries order reliably.
    protected $dateFormat = 'Y-m-d H:i:s.u';

    protected $fillable = [
        'transfer_id',
        'account_id',
        'direction',
        'amount_minor',
        'balance_after_minor',
    ];

    protected function casts(): array
    {
        return [
            'amount_minor' => 'integer',
            'balance_after_minor' => 'integer',
        ];
    }

    public function transfer(): BelongsTo
    {
        return $this->belongsTo(Transfer::class);
    }

    public function account(): BelongsTo
    {
        return $this->belongsTo(Account::class);
    }
}