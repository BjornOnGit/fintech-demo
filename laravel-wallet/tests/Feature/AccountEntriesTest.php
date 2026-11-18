<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Str;
use Tests\TestCase;

class AccountEntriesTest extends TestCase
{
    use RefreshDatabase;

    public function test_lists_entries_newest_first(): void
    {
        $account = Account::factory()->create();
        $transfer = Transfer::factory()->create();

        // Inserted out of order on purpose.
        $oldest = $this->makeEntry($account, $transfer, '2026-01-01 10:00:00');
        $newest = $this->makeEntry($account, $transfer, '2026-01-03 10:00:00');
        $middle = $this->makeEntry($account, $transfer, '2026-01-02 10:00:00');

        $response = $this->getJson("/api/accounts/{$account->id}/entries")
            ->assertOk()
            ->assertJsonPath('total', 3)
            ->assertJsonCount(3, 'data')
            ->assertJsonStructure([
                'data' => ['*' => [
                    'id',
                    'transfer_id',
                    'account_id',
                    'direction',
                    'amount_minor',
                    'balance_after_minor',
                    'created_at',
                ]],
            ]);

        $this->assertSame(
            [$newest->id, $middle->id, $oldest->id],
            $response->json('data.*.id')
        );
    }

    public function test_orders_entries_within_the_same_second_by_microseconds(): void
    {
        $account = Account::factory()->create();
        $transfer = Transfer::factory()->create();

        // The earlier entry has the higher id, so ordering by id alone would get this wrong.
        $earlier = $this->makeEntry($account, $transfer, '2026-01-01 10:00:00.100000', 'ffffffff-ffff-4fff-8fff-ffffffffffff');
        $later = $this->makeEntry($account, $transfer, '2026-01-01 10:00:00.200000', '00000000-0000-4000-8000-000000000000');

        $response = $this->getJson("/api/accounts/{$account->id}/entries")->assertOk();

        $this->assertSame([$later->id, $earlier->id], $response->json('data.*.id'));
    }

    public function test_breaks_identical_timestamps_by_id_descending(): void
    {
        $account = Account::factory()->create();
        $transfer = Transfer::factory()->create();
        $time = '2026-01-01 10:00:00.500000';

        // Inserted out of id order on purpose.
        $b = $this->makeEntry($account, $transfer, $time, '00000000-0000-4000-8000-000000000002');
        $c = $this->makeEntry($account, $transfer, $time, '00000000-0000-4000-8000-000000000003');
        $a = $this->makeEntry($account, $transfer, $time, '00000000-0000-4000-8000-000000000001');

        $response = $this->getJson("/api/accounts/{$account->id}/entries")->assertOk();

        $this->assertSame([$c->id, $b->id, $a->id], $response->json('data.*.id'));
    }

    public function test_paginates_with_the_default_page_size(): void
    {
        $account = Account::factory()->create();
        $newestFirst = array_reverse($this->seedEntries($account, 25));

        $pageOne = $this->getJson("/api/accounts/{$account->id}/entries")
            ->assertOk()
            ->assertJsonPath('total', 25)
            ->assertJsonPath('per_page', 20)
            ->assertJsonPath('current_page', 1)
            ->assertJsonPath('last_page', 2)
            ->assertJsonCount(20, 'data');

        $this->assertSame(array_slice($newestFirst, 0, 20), $pageOne->json('data.*.id'));

        $pageTwo = $this->getJson("/api/accounts/{$account->id}/entries?page=2")
            ->assertOk()
            ->assertJsonPath('current_page', 2)
            ->assertJsonCount(5, 'data');

        $this->assertSame(array_slice($newestFirst, 20), $pageTwo->json('data.*.id'));
    }

    public function test_page_size_comes_from_config(): void
    {
        config(['wallet.entries_per_page' => 10]);

        $account = Account::factory()->create();
        $this->seedEntries($account, 25);

        $this->getJson("/api/accounts/{$account->id}/entries")
            ->assertOk()
            ->assertJsonPath('per_page', 10)
            ->assertJsonPath('last_page', 3)
            ->assertJsonCount(10, 'data');
    }

    public function test_returns_only_that_accounts_entries(): void
    {
        $account = Account::factory()->create();
        $other = Account::factory()->create();
        $transfer = Transfer::factory()->create();

        $mine = $this->makeEntry($account, $transfer, '2026-01-01 10:00:00');
        $this->makeEntry($other, $transfer, '2026-01-02 10:00:00');

        $response = $this->getJson("/api/accounts/{$account->id}/entries")
            ->assertOk()
            ->assertJsonPath('total', 1);

        $this->assertSame([$mine->id], $response->json('data.*.id'));
    }

    public function test_returns_an_empty_page_for_an_account_with_no_entries(): void
    {
        $account = Account::factory()->create();

        $this->getJson("/api/accounts/{$account->id}/entries")
            ->assertOk()
            ->assertJsonPath('total', 0)
            ->assertJsonCount(0, 'data');
    }

    public function test_returns_404_for_an_unknown_account(): void
    {
        $this->getJson('/api/accounts/' . Str::uuid() . '/entries')->assertNotFound();
    }

    public function test_returns_404_for_an_id_that_is_not_a_uuid(): void
    {
        $this->getJson('/api/accounts/not-a-uuid/entries')->assertNotFound();
    }

    /**
     * Insert an entry with an explicit created_at (and optionally an explicit id).
     */
    private function makeEntry(Account $account, Transfer $transfer, string $createdAt, ?string $id = null): LedgerEntry
    {
        $entry = new LedgerEntry;

        $entry->forceFill([
            'transfer_id' => $transfer->id,
            'account_id' => $account->id,
            'direction' => LedgerEntry::DIRECTION_CREDIT,
            'amount_minor' => 100,
            'balance_after_minor' => 100,
            'created_at' => $createdAt,
        ]);

        if ($id !== null) {
            $entry->id = $id;
        }

        $entry->save();

        return $entry;
    }

    /**
     * Seed $count entries one second apart. Returns their ids, oldest first.
     *
     * @return array<int, string>
     */
    private function seedEntries(Account $account, int $count): array
    {
        $transfer = Transfer::factory()->create();
        $ids = [];

        for ($i = 0; $i < $count; $i++) {
            $createdAt = Carbon::parse('2026-01-01 10:00:00')->addSeconds($i)->toDateTimeString();
            $ids[] = $this->makeEntry($account, $transfer, $createdAt)->id;
        }

        return $ids;
    }
}