<?php

namespace Tests\Feature;

use App\Jobs\SendTransactionNotification;
use App\Models\Account;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;

class FundingCreditDuplicateTest extends TestCase
{
    use RefreshDatabase;

    private const TOKEN = 'secret-service-token';

    private const URI = '/api/internal/funding/credit';

    protected function setUp(): void
    {
        parent::setUp();

        config(['wallet.service_token' => self::TOKEN]);

        $this->seed(SystemAccountsSeeder::class);
    }

    public function test_a_duplicate_reference_returns_200_and_credits_once(): void
    {
        $account = Account::factory()->create(['balance_minor' => 1000]);
        $body = $this->body($account);

        $first = $this->postJson(self::URI, $body, $this->auth())->assertCreated();
        $second = $this->postJson(self::URI, $body, $this->auth())->assertOk();

        // The original transfer comes back unchanged.
        $this->assertSame($first->json('id'), $second->json('id'));
        $second->assertExactJson($first->json());

        // The balance was credited once, not twice.
        $this->assertSame(6000, $account->fresh()->balance_minor);
        $this->assertSame(-5000, $this->clearing()->balance_minor);

        $this->assertSame(1, Transfer::count());
        $this->assertSame(2, LedgerEntry::count());
    }

    public function test_a_replay_does_not_dispatch_another_notification(): void
    {
        Queue::fake();

        $account = Account::factory()->create();
        $body = $this->body($account);

        $this->postJson(self::URI, $body, $this->auth())->assertCreated();
        $this->postJson(self::URI, $body, $this->auth())->assertOk();

        Queue::assertPushed(SendTransactionNotification::class, 1);
    }

    public function test_a_replay_with_the_account_id_in_upper_case_is_still_a_replay(): void
    {
        $account = Account::factory()->create(['balance_minor' => 1000]);

        $this->postJson(self::URI, $this->body($account), $this->auth())->assertCreated();

        $this->postJson(
            self::URI,
            $this->body($account, ['account_id' => strtoupper($account->id)]),
            $this->auth()
        )->assertOk();

        $this->assertSame(6000, $account->fresh()->balance_minor);
        $this->assertSame(1, Transfer::count());
    }

    public function test_the_same_reference_with_a_different_amount_is_a_conflict(): void
    {
        $account = Account::factory()->create(['balance_minor' => 1000]);

        $this->postJson(self::URI, $this->body($account), $this->auth())->assertCreated();

        $this->postJson(self::URI, $this->body($account, ['amount_minor' => 7000]), $this->auth())
            ->assertStatus(409)
            ->assertExactJson([
                'message' => 'This reference was already used for a different transfer.',
                'code' => 'reference_conflict',
            ]);

        $this->assertSame(6000, $account->fresh()->balance_minor);
        $this->assertSame(1, Transfer::count());
        $this->assertSame(2, LedgerEntry::count());
    }

    public function test_the_same_reference_for_a_different_account_is_a_conflict(): void
    {
        $account = Account::factory()->create(['balance_minor' => 1000]);
        $other = Account::factory()->create(['balance_minor' => 1000]);

        $this->postJson(self::URI, $this->body($account), $this->auth())->assertCreated();

        $this->postJson(self::URI, $this->body($other), $this->auth())
            ->assertStatus(409)
            ->assertJson(['code' => 'reference_conflict']);

        $this->assertSame(6000, $account->fresh()->balance_minor);
        $this->assertSame(1000, $other->fresh()->balance_minor);
        $this->assertSame(1, Transfer::count());
    }

    public function test_a_reference_already_used_by_a_non_funding_transfer_is_a_conflict(): void
    {
        $account = Account::factory()->create(['balance_minor' => 1000]);

        // Same reference, same account, same amount. Only the type differs.
        Transfer::factory()->create([
            'reference' => 'gw-ref-1',
            'type' => Transfer::TYPE_INTERNAL,
            'status' => Transfer::STATUS_SUCCESS,
            'to_account_id' => $account->id,
            'amount_minor' => 5000,
        ]);

        $this->postJson(self::URI, $this->body($account), $this->auth())
            ->assertStatus(409)
            ->assertJson(['code' => 'reference_conflict']);

        $this->assertSame(1000, $account->fresh()->balance_minor);
        $this->assertSame(1, Transfer::count());
        $this->assertSame(0, LedgerEntry::count());
    }

    private function clearing(): Account
    {
        return Account::where('owner_ref', SystemAccountsSeeder::FUNDING_CLEARING)->firstOrFail();
    }

    /**
     * @return array<string, string>
     */
    private function auth(): array
    {
        return ['Authorization' => 'Bearer '.self::TOKEN];
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function body(Account $account, array $overrides = []): array
    {
        return array_merge([
            'reference' => 'gw-ref-1',
            'account_id' => $account->id,
            'amount_minor' => 5000,
        ], $overrides);
    }
}