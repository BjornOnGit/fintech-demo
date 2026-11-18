<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\IdempotencyKey;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class IdempotencyTest extends TestCase
{
    use RefreshDatabase;

    public function test_the_same_transfer_posted_twice_with_one_key_happens_once(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create(['balance_minor' => 1000]);
        $body = $this->body($from, $to);
        $headers = ['Idempotency-Key' => 'key-1'];

        $first = $this->postJson('/api/transfers', $body, $headers)
            ->assertCreated()
            ->assertHeaderMissing('Idempotent-Replayed');

        $second = $this->postJson('/api/transfers', $body, $headers)
            ->assertCreated()
            ->assertHeader('Idempotent-Replayed', 'true');

        // Same response both times.
        $this->assertSame($first->json(), $second->json());

        // One transfer, one set of ledger entries, money moved once.
        $this->assertSame(1, Transfer::count());
        $this->assertSame(2, LedgerEntry::count());
        $this->assertSame(3500, $from->fresh()->balance_minor);
        $this->assertSame(2500, $to->fresh()->balance_minor);

        // The response is stored and the lock is cleared.
        $record = IdempotencyKey::where('key', 'key-1')->first();
        $this->assertSame(201, $record->response_code);
        $this->assertSame($first->json(), $record->response_body);
        $this->assertNull($record->locked_at);
    }

    public function test_a_missing_key_is_rejected_and_nothing_happens(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create(['balance_minor' => 1000]);

        $this->postJson('/api/transfers', $this->body($from, $to))
            ->assertStatus(400)
            ->assertJson(['code' => 'idempotency_key_required']);

        $this->assertSame(0, Transfer::count());
        $this->assertSame(0, LedgerEntry::count());
        $this->assertSame(0, IdempotencyKey::count());
        $this->assertSame(5000, $from->fresh()->balance_minor);
        $this->assertSame(1000, $to->fresh()->balance_minor);
    }

    public function test_the_same_key_with_a_different_amount_is_rejected(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create(['balance_minor' => 1000]);
        $headers = ['Idempotency-Key' => 'key-1'];

        $this->postJson('/api/transfers', $this->body($from, $to, 1500), $headers)->assertCreated();

        $this->postJson('/api/transfers', $this->body($from, $to, 2000), $headers)
            ->assertStatus(422)
            ->assertJson(['code' => 'idempotency_key_mismatch']);

        $this->assertSame(1, Transfer::count());
        $this->assertSame(2, LedgerEntry::count());
        $this->assertSame(3500, $from->fresh()->balance_minor);
        $this->assertSame(2500, $to->fresh()->balance_minor);
    }

    public function test_an_insufficient_funds_failure_does_not_lock_the_key(): void
    {
        $from = Account::factory()->create(['balance_minor' => 1000]);
        $to = Account::factory()->create(['balance_minor' => 0]);
        $body = $this->body($from, $to, 1500);
        $headers = ['Idempotency-Key' => 'key-poor'];

        $this->postJson('/api/transfers', $body, $headers)
            ->assertStatus(422)
            ->assertJson(['code' => 'insufficient_funds']);

        // The failure released the key and left nothing behind.
        $this->assertSame(0, IdempotencyKey::count());
        $this->assertSame(0, Transfer::count());

        // After a top-up, the same request with the same key succeeds.
        $from->update(['balance_minor' => 5000]);

        $this->postJson('/api/transfers', $body, $headers)
            ->assertCreated()
            ->assertHeaderMissing('Idempotent-Replayed');

        $this->assertSame(1, Transfer::count());
        $this->assertSame(3500, $from->fresh()->balance_minor);
        $this->assertSame(1500, $to->fresh()->balance_minor);
    }

    /**
     * @return array<string, mixed>
     */
    private function body(Account $from, Account $to, int $amount = 1500, string $reference = 'ref-1'): array
    {
        return [
            'reference' => $reference,
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
            'amount_minor' => $amount,
        ];
    }
}