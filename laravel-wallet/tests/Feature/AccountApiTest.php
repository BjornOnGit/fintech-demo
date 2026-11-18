<?php

namespace Tests\Feature;

use App\Models\Account;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class AccountApiTest extends TestCase
{
    use RefreshDatabase;

    public function test_creates_an_account_with_defaults(): void
    {
        $response = $this->postJson('/api/accounts', ['owner_ref' => '08031234567']);

        $response->assertCreated()
            ->assertJsonStructure(['id', 'owner_ref', 'currency', 'balance_minor'])
            ->assertJson([
                'owner_ref' => '08031234567',
                'currency' => 'NGN',
                'balance_minor' => 0,
            ]);

        $this->assertTrue(Str::isUuid($response->json('id')));
        $this->assertDatabaseHas('accounts', [
            'id' => $response->json('id'),
            'owner_ref' => '08031234567',
        ]);
    }

    public function test_creates_an_account_with_an_explicit_currency(): void
    {
        $this->postJson('/api/accounts', ['owner_ref' => '08031234567', 'currency' => 'USD'])
            ->assertCreated()
            ->assertJson(['currency' => 'USD']);
    }

    public function test_owner_ref_is_required(): void
    {
        $this->postJson('/api/accounts', [])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['owner_ref']);

        $this->assertSame(0, Account::count());
    }

    public function test_owner_ref_must_be_a_string(): void
    {
        $this->postJson('/api/accounts', ['owner_ref' => ['not', 'a', 'string']])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['owner_ref']);
    }

    public function test_currency_must_be_three_uppercase_letters(): void
    {
        foreach (['NAIRA', 'ng', 'ngn', '12!'] as $currency) {
            $this->postJson('/api/accounts', ['owner_ref' => '08031234567', 'currency' => $currency])
                ->assertStatus(422)
                ->assertJsonValidationErrors(['currency']);
        }

        $this->assertSame(0, Account::count());
    }

    public function test_clients_cannot_set_balance_or_system_flags(): void
    {
        $response = $this->postJson('/api/accounts', [
            'owner_ref' => '08031234567',
            'balance_minor' => 999999,
            'is_system' => true,
            'allow_negative' => true,
        ]);

        $response->assertCreated()->assertJson(['balance_minor' => 0]);

        $account = Account::find($response->json('id'));
        $this->assertSame(0, $account->balance_minor);
        $this->assertFalse($account->is_system);
        $this->assertFalse($account->allow_negative);
    }

    public function test_shows_an_account(): void
    {
        $account = Account::factory()->create([
            'owner_ref' => '08031234567',
            'balance_minor' => 2500,
        ]);

        $this->getJson("/api/accounts/{$account->id}")
            ->assertOk()
            ->assertExactJson([
                'id' => $account->id,
                'owner_ref' => '08031234567',
                'currency' => 'NGN',
                'balance_minor' => 2500,
            ]);
    }

    public function test_returns_404_for_an_unknown_account(): void
    {
        $this->getJson('/api/accounts/' . Str::uuid())->assertNotFound();
    }

    public function test_returns_404_for_an_id_that_is_not_a_uuid(): void
    {
        $this->getJson('/api/accounts/not-a-uuid')->assertNotFound();
    }
}