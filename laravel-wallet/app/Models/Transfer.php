<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Transfer extends Model
{
    use HasFactory, HasUuids;

    public const TYPE_INTERNAL = 'internal';
    public const TYPE_FUNDING = 'funding';
    public const TYPE_PAYOUT = 'payout';
    public const TYPE_FUND_SUBSCRIPTION = 'fund_subscription';
    public const TYPE_FUND_REDEMPTION = 'fund_redemption';

    public const STATUS_PENDING = 'pending';
    public const STATUS_SUCCESS = 'success';
    public const STATUS_FAILED = 'failed';
    public const STATUS_REVERSED = 'reversed';

    protected $fillable = [
        'reference',
        'type',
        'status',
        'from_account_id',
        'to_account_id',
        'amount_minor',
        'meta',
    ];

    protected function casts(): array
    {
        return [
            'amount_minor' => 'integer',
            'meta' => 'array',
        ];
    }

    public function ledgerEntries(): HasMany
    {
        return $this->hasMany(LedgerEntry::class);
    }
}