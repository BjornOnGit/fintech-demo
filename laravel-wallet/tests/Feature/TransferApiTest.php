<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class TransferApiTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        // POST /api/transfers requires an Idempotency-Key. Failed requests release their key,
        // so the tests that expect errors can safely share this one.
        $this->withHeaders(['Idempotency-Key' => 'test-key']);
    }

    public function test_creates_a_transfer(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create(['balance_minor' => 1000]);

        $response = $this->postJson('/api/transfers', [
            'reference' => 'ref-1',
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
            'amount_minor' => 1500,
        ]);

        $response->assertCreated();

        $id = $response->json('id');
        $this->assertTrue(Str::isUuid($id));

        $response->assertExactJson([
            'id' => $id,
            'reference' => 'ref-1',
            'type' => 'internal',
            'status' => 'success',
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
            'amount_minor' => 1500,
        ]);

        $this->assertSame(3500, $from->fresh()->balance_minor);
        $this->assertSame(2500, $to->fresh()->balance_minor);
        $this->assertSame(2, LedgerEntry::where('transfer_id', $id)->count());
    }

    public function test_returns_422_on_insufficient_funds_and_changes_nothing(): void
    {
        $from = Account::factory()->create(['balance_minor' => 1000]);
        $to = Account::factory()->create(['balance_minor' => 200]);

        $this->postJson('/api/transfers', [
            'reference' => 'ref-poor',
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
            'amount_minor' => 5000,
        ])
            ->assertStatus(422)
            ->assertExactJson([
                'message' => 'Insufficient funds.',
                'code' => 'insufficient_funds',
            ]);

        $this->assertSame(1000, $from->fresh()->balance_minor);
        $this->assertSame(200, $to->fresh()->balance_minor);
        $this->assertSame(0, Transfer::count());
        $this->assertSame(0, LedgerEntry::count());
    }

    public function test_rejects_invalid_amounts(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create();

        // 10.0 is not in this list: PHP's json_encode() sends it as `10`, which is a valid integer.
        // A float written literally in the JSON body is tested separately below.
        foreach ([0, -100, 10.5, 'abc', '10.5', true, null] as $amount) {
            $response = $this->postJson('/api/transfers', [
                'reference' => 'ref-bad-amount',
                'from_account_id' => $from->id,
                'to_account_id' => $to->id,
                'amount_minor' => $amount,
            ]);

            $this->assertSame(
                422,
                $response->status(),
                'This amount was accepted: ' . var_export($amount, true)
            );
            $response->assertJsonValidationErrors(['amount_minor']);
        }

        $this->assertSame(0, Transfer::count());
        $this->assertSame(5000, $from->fresh()->balance_minor);
    }

    public function test_rejects_a_float_written_in_the_json_body(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create();

        // postJson() cannot send this, because json_encode(10.0) produces `10`. Send the raw body.
        $body = sprintf(
            '{"reference":"ref-float","from_account_id":"%s","to_account_id":"%s","amount_minor":10.0}',
            $from->id,
            $to->id
        );

        $this->call('POST', '/api/transfers', [], [], [], [
            'CONTENT_TYPE' => 'application/json',
            'HTTP_ACCEPT' => 'application/json',
            'HTTP_IDEMPOTENCY_KEY' => 'test-key',
        ], $body)
            ->assertStatus(422)
            ->assertJsonValidationErrors(['amount_minor']);

        $this->assertSame(0, Transfer::count());
        $this->assertSame(5000, $from->fresh()->balance_minor);
    }

    public function test_accepts_an_amount_sent_as_an_integer_string(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create();

        $response = $this->postJson('/api/transfers', [
            'reference' => 'ref-string-amount',
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
            'amount_minor' => '1500',
        ])->assertCreated();

        $this->assertSame(1500, $response->json('amount_minor'));
        $this->assertSame(3500, $from->fresh()->balance_minor);
    }

    public function test_requires_every_field(): void
    {
        $this->postJson('/api/transfers', [])
            ->assertStatus(422)
            ->assertJsonValidationErrors([
                'reference',
                'from_account_id',
                'to_account_id',
                'amount_minor',
            ]);
    }

    public function test_rejects_unknown_or_malformed_account_ids(): void
    {
        $real = Account::factory()->create(['balance_minor' => 5000]);

        $this->postJson('/api/transfers', [
            'reference' => 'ref-unknown-from',
            'from_account_id' => (string) Str::uuid(),
            'to_account_id' => $real->id,
            'amount_minor' => 100,
        ])->assertStatus(422)->assertJsonValidationErrors(['from_account_id']);

        $this->postJson('/api/transfers', [
            'reference' => 'ref-unknown-to',
            'from_account_id' => $real->id,
            'to_account_id' => (string) Str::uuid(),
            'amount_minor' => 100,
        ])->assertStatus(422)->assertJsonValidationErrors(['to_account_id']);

        $this->postJson('/api/transfers', [
            'reference' => 'ref-malformed',
            'from_account_id' => 'not-a-uuid',
            'to_account_id' => $real->id,
            'amount_minor' => 100,
        ])->assertStatus(422)->assertJsonValidationErrors(['from_account_id']);

        $this->assertSame(0, Transfer::count());
        $this->assertSame(5000, $real->fresh()->balance_minor);
    }

    public function test_rejects_a_transfer_to_the_same_account(): void
    {
        $account = Account::factory()->create(['balance_minor' => 5000]);

        $this->postJson('/api/transfers', [
            'reference' => 'ref-same',
            'from_account_id' => $account->id,
            'to_account_id' => $account->id,
            'amount_minor' => 100,
        ])->assertStatus(422)->assertJsonValidationErrors(['to_account_id']);

        $this->assertSame(0, Transfer::count());
        $this->assertSame(0, LedgerEntry::count());
        $this->assertSame(5000, $account->fresh()->balance_minor);
    }

    public function test_rejects_system_accounts_on_both_sides(): void
    {
        $clearing = Account::factory()->create(['is_system' => true, 'allow_negative' => true]);
        $pool = Account::factory()->create(['is_system' => true]);
        $user = Account::factory()->create(['balance_minor' => 1000]);

        // Nobody can mint money by debiting the clearing account.
        $this->postJson('/api/transfers', [
            'reference' => 'ref-mint',
            'from_account_id' => $clearing->id,
            'to_account_id' => $user->id,
            'amount_minor' => 100,
        ])->assertStatus(422)->assertJsonValidationErrors(['from_account_id']);

        // Nobody can pay straight into the fund pool.
        $this->postJson('/api/transfers', [
            'reference' => 'ref-pool',
            'from_account_id' => $user->id,
            'to_account_id' => $pool->id,
            'amount_minor' => 100,
        ])->assertStatus(422)->assertJsonValidationErrors(['to_account_id']);

        $this->assertSame(0, Transfer::count());
        $this->assertSame(0, $clearing->fresh()->balance_minor);
        $this->assertSame(1000, $user->fresh()->balance_minor);
    }

    public function test_replaying_a_reference_with_a_new_key_returns_the_existing_transfer(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create(['balance_minor' => 1000]);

        $body = [
            'reference' => 'ref-replay',
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
            'amount_minor' => 1500,
        ];

        // Two different keys, so the idempotency middleware lets both through
        // and the reference check in TransferService is what stops the second one.
        $first = $this->postJson('/api/transfers', $body, ['Idempotency-Key' => 'key-first'])->assertCreated();
        $second = $this->postJson('/api/transfers', $body, ['Idempotency-Key' => 'key-second'])->assertOk();

        $this->assertSame($first->json('id'), $second->json('id'));
        $this->assertSame(1, Transfer::where('reference', 'ref-replay')->count());
        $this->assertSame(2, LedgerEntry::count());
        $this->assertSame(3500, $from->fresh()->balance_minor);
        $this->assertSame(2500, $to->fresh()->balance_minor);
    }
}