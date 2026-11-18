<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\Transfer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class TransferShowTest extends TestCase
{
    use RefreshDatabase;

    public function test_returns_a_transfer_by_reference(): void
    {
        $from = Account::factory()->create();
        $to = Account::factory()->create();

        $transfer = Transfer::factory()->create([
            'reference' => 'ussd-sess-123-transfer',
            'type' => Transfer::TYPE_INTERNAL,
            'status' => Transfer::STATUS_SUCCESS,
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
            'amount_minor' => 2500,
        ]);

        $this->getJson('/api/transfers/ussd-sess-123-transfer')
            ->assertOk()
            ->assertExactJson([
                'id' => $transfer->id,
                'reference' => 'ussd-sess-123-transfer',
                'type' => 'internal',
                'status' => 'success',
                'from_account_id' => $from->id,
                'to_account_id' => $to->id,
                'amount_minor' => 2500,
            ]);
    }

    public function test_returns_the_same_body_the_create_endpoint_returned(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create();

        $created = $this->postJson('/api/transfers', [
            'reference' => 'ref-roundtrip',
            'from_account_id' => $from->id,
            'to_account_id' => $to->id,
            'amount_minor' => 1500,
        ], ['Idempotency-Key' => 'key-roundtrip'])->assertCreated();

        $this->getJson('/api/transfers/ref-roundtrip')
            ->assertOk()
            ->assertExactJson($created->json());
    }

    public function test_matches_the_reference_exactly(): void
    {
        Transfer::factory()->create(['reference' => 'ref-abc']);

        $this->getJson('/api/transfers/ref-ab')->assertNotFound();
        $this->getJson('/api/transfers/ref-abcd')->assertNotFound();
        $this->getJson('/api/transfers/REF-ABC')->assertNotFound();

        $this->getJson('/api/transfers/ref-abc')->assertOk();
    }

    public function test_returns_404_for_an_unknown_reference(): void
    {
        $this->getJson('/api/transfers/does-not-exist')->assertNotFound();
    }
}