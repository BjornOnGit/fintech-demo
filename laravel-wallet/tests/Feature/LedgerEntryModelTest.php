<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\TestCase;

class LedgerEntryModelTest extends TestCase
{
    use RefreshDatabase;

    public function test_entry_exposes_its_transfer_and_account(): void
    {
        $account = Account::factory()->create();
        $transfer = Transfer::factory()->create();

        $entry = LedgerEntry::create([
            'transfer_id' => $transfer->id,
            'account_id' => $account->id,
            'direction' => 'debit',
            'amount_minor' => 1000,
            'balance_after_minor' => 0,
        ]);

        $entry = LedgerEntry::find($entry->id);

        $this->assertTrue($entry->transfer->is($transfer));
        $this->assertTrue($entry->account->is($account));
        $this->assertIsInt($entry->amount_minor);
        $this->assertNotNull($entry->created_at);
    }

    public function test_transfer_and_account_expose_their_entries(): void
    {
        $account = Account::factory()->create();
        $transfer = Transfer::factory()->create();

        $entry = LedgerEntry::create([
            'transfer_id' => $transfer->id,
            'account_id' => $account->id,
            'direction' => 'credit',
            'amount_minor' => 1000,
            'balance_after_minor' => 1000,
        ]);

        $this->assertTrue($transfer->ledgerEntries->first()->is($entry));
        $this->assertTrue($account->ledgerEntries->first()->is($entry));
    }

    public function test_entry_id_is_a_uuid(): void
    {
        $entry = LedgerEntry::create([
            'transfer_id' => Transfer::factory()->create()->id,
            'account_id' => Account::factory()->create()->id,
            'direction' => 'debit',
            'amount_minor' => 1000,
            'balance_after_minor' => 0,
        ]);

        $this->assertTrue(Str::isUuid($entry->id));
        $this->assertTrue(Str::isUuid(LedgerEntry::find($entry->id)->id));
    }

    public function test_created_at_keeps_microsecond_precision(): void
    {
        $account = Account::factory()->create();
        $transfer = Transfer::factory()->create();

        Carbon::setTestNow(Carbon::parse('2026-01-01 10:00:00.123456'));

        try {
            $entry = LedgerEntry::create([
                'transfer_id' => $transfer->id,
                'account_id' => $account->id,
                'direction' => 'debit',
                'amount_minor' => 1000,
                'balance_after_minor' => 0,
            ]);
        } finally {
            Carbon::setTestNow();
        }

        // What the database actually stored.
        $stored = DB::table('ledger_entries')->where('id', $entry->id)->value('created_at');
        $this->assertSame('2026-01-01 10:00:00.123456', $stored);

        // What the model reads back.
        $this->assertSame(
            '2026-01-01 10:00:00.123456',
            LedgerEntry::find($entry->id)->created_at->format('Y-m-d H:i:s.u')
        );
    }
}