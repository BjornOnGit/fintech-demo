<?php

namespace Tests\Feature;

use App\Models\Account;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class AccountByOwnerTest extends TestCase
{
    use RefreshDatabase;

    public function test_returns_an_account_by_owner_ref(): void
    {
        $account = Account::factory()->create([
            'owner_ref' => '08031234567',
            'balance_minor' => 2500,
        ]);

        $this->getJson('/api/accounts/by-owner/08031234567')
            ->assertOk()
            ->assertExactJson([
                'id' => $account->id,
                'owner_ref' => '08031234567',
                'currency' => 'NGN',
                'balance_minor' => 2500,
            ]);
    }

    public function test_returns_404_for_an_unknown_owner_ref(): void
    {
        Account::factory()->create(['owner_ref' => '08031234567']);

        $this->getJson('/api/accounts/by-owner/08099999999')->assertNotFound();
    }

    public function test_returns_the_oldest_account_when_several_share_an_owner_ref(): void
    {
        // Created newest first, so insertion order is the opposite of age.
        Account::factory()->create(['owner_ref' => '08031234567', 'created_at' => now()]);
        $oldest = Account::factory()->create(['owner_ref' => '08031234567', 'created_at' => now()->subDays(2)]);
        Account::factory()->create(['owner_ref' => '08031234567', 'created_at' => now()->subDay()]);

        $this->getJson('/api/accounts/by-owner/08031234567')
            ->assertOk()
            ->assertJson(['id' => $oldest->id]);
    }

    public function test_breaks_created_at_ties_by_lowest_id(): void
    {
        $sameTime = now()->subHour();

        $ids = [
            Account::factory()->create(['owner_ref' => '08031234567', 'created_at' => $sameTime])->id,
            Account::factory()->create(['owner_ref' => '08031234567', 'created_at' => $sameTime])->id,
            Account::factory()->create(['owner_ref' => '08031234567', 'created_at' => $sameTime])->id,
        ];
        sort($ids);

        $this->getJson('/api/accounts/by-owner/08031234567')
            ->assertOk()
            ->assertJson(['id' => $ids[0]]);
    }

    public function test_never_returns_a_system_account(): void
    {
        // A system account alone is invisible to the lookup.
        Account::factory()->create([
            'owner_ref' => 'FUNDING_CLEARING',
            'is_system' => true,
            'allow_negative' => true,
        ]);

        $this->getJson('/api/accounts/by-owner/FUNDING_CLEARING')->assertNotFound();

        // A system account sharing an owner_ref with a user account never wins, even if older.
        Account::factory()->create([
            'owner_ref' => 'SHARED',
            'is_system' => true,
            'created_at' => now()->subYear(),
        ]);
        $user = Account::factory()->create(['owner_ref' => 'SHARED', 'created_at' => now()]);

        $this->getJson('/api/accounts/by-owner/SHARED')
            ->assertOk()
            ->assertJson(['id' => $user->id]);
    }
}