<?php

namespace Tests\Feature;

use App\Jobs\SendTransactionNotification;
use App\Models\Account;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Str;
use Tests\TestCase;

class FundingCreditTest extends TestCase
{
    use RefreshDatabase;

    private const TOKEN = 'secret-service-token';

    private const URI = '/api/internal/funding/credit';

    protected function setUp(): void
    {
        parent::setUp();

        config(['wallet.service_token' => self::TOKEN]);
    }

    public function test_returns_401_without_a_token(): void
    {
        $account = Account::factory()->create();

        $this->postJson(self::URI, $this->body($account))
            ->assertStatus(401)
            ->assertJson(['code' => 'unauthenticated']);

        $this->assertSame(0, Transfer::count());
    }

    public function test_returns_401_with_a_wrong_token(): void
    {
        $account = Account::factory()->create();

        $this->postJson(self::URI, $this->body($account), ['Authorization' => 'Bearer wrong-token'])
            ->assertStatus(401)
            ->assertJson(['code' => 'unauthenticated']);

        $this->assertSame(0, Transfer::count());
    }

    public function test_authentication_is_checked_before_validation(): void
    {
        // An empty body is invalid, but without a token the answer must be 401, not 422.
        $this->postJson(self::URI, [])->assertStatus(401);
    }

    public function test_requires_every_field(): void
    {
        $this->postJson(self::URI, [], $this->auth())
            ->assertStatus(422)
            ->assertJsonValidationErrors(['reference', 'account_id', 'amount_minor']);
    }

    public function test_rejects_invalid_amounts(): void
    {
        $account = Account::factory()->create();

        // 10.0 is not in this list: PHP's json_encode() sends it as `10`, which is a valid integer.
        // A float written literally in the JSON body is tested separately below.
        foreach ([0, -100, 10.5, 'abc', '10.5', true, null] as $amount) {
            $response = $this->postJson(
                self::URI,
                $this->body($account, ['amount_minor' => $amount]),
                $this->auth()
            );

            $this->assertSame(
                422,
                $response->status(),
                'This amount was accepted: ' . var_export($amount, true)
            );
            $response->assertJsonValidationErrors(['amount_minor']);
        }

        $this->assertSame(0, Transfer::count());
    }

    public function test_rejects_a_float_written_in_the_json_body(): void
    {
        $account = Account::factory()->create();

        // postJson() cannot send this, because json_encode(10.0) produces `10`. Send the raw body.
        $body = sprintf(
            '{"reference":"gw-ref-float","account_id":"%s","amount_minor":10.0}',
            $account->id
        );

        $this->call('POST', self::URI, [], [], [], [
            'CONTENT_TYPE' => 'application/json',
            'HTTP_ACCEPT' => 'application/json',
            'HTTP_AUTHORIZATION' => 'Bearer '.self::TOKEN,
        ], $body)
            ->assertStatus(422)
            ->assertJsonValidationErrors(['amount_minor']);

        $this->assertSame(0, Transfer::count());
    }

    public function test_rejects_an_invalid_reference(): void
    {
        $account = Account::factory()->create();

        foreach ([str_repeat('a', 256), ['a'], 123, ''] as $reference) {
            $this->postJson(
                self::URI,
                $this->body($account, ['reference' => $reference]),
                $this->auth()
            )
                ->assertStatus(422)
                ->assertJsonValidationErrors(['reference']);
        }

        $this->assertSame(0, Transfer::count());
    }

    public function test_rejects_unknown_or_malformed_account_ids(): void
    {
        foreach ([(string) Str::uuid(), 'not-a-uuid'] as $accountId) {
            $this->postJson(
                self::URI,
                ['reference' => 'gw-ref-1', 'account_id' => $accountId, 'amount_minor' => 5000],
                $this->auth()
            )
                ->assertStatus(422)
                ->assertJsonValidationErrors(['account_id']);
        }

        $this->assertSame(0, Transfer::count());
    }

    public function test_rejects_system_accounts(): void
    {
        $system = Account::factory()->create(['is_system' => true, 'allow_negative' => true]);

        $this->postJson(self::URI, $this->body($system), $this->auth())
            ->assertStatus(422)
            ->assertJsonValidationErrors(['account_id']);

        $this->assertSame(0, Transfer::count());
    }

    public function test_credits_the_account_and_returns_201(): void
    {
        $this->seed(SystemAccountsSeeder::class);
        $clearing = $this->clearing();
        $account = Account::factory()->create(['balance_minor' => 1000]);

        $response = $this->postJson(self::URI, $this->body($account), $this->auth())
            ->assertCreated();

        $id = $response->json('id');
        $this->assertTrue(Str::isUuid($id));

        $response->assertExactJson([
            'id' => $id,
            'reference' => 'gw-ref-1',
            'type' => 'funding',
            'status' => 'success',
            'from_account_id' => $clearing->id,
            'to_account_id' => $account->id,
            'amount_minor' => 5000,
        ]);

        // The user's balance went up by exactly the amount.
        $this->assertSame(6000, $account->fresh()->balance_minor);

        // The clearing account paid for it, which is why it is allowed to go negative.
        $this->assertSame(-5000, $clearing->fresh()->balance_minor);

        $this->assertSame(1, Transfer::count());
        $this->assertSame('funding', Transfer::first()->type);
    }

    public function test_the_credit_writes_a_balanced_pair_of_ledger_entries(): void
    {
        $this->seed(SystemAccountsSeeder::class);
        $clearing = $this->clearing();
        $account = Account::factory()->create(['balance_minor' => 1000]);

        $this->postJson(self::URI, $this->body($account), $this->auth())->assertCreated();

        $this->assertSame(2, LedgerEntry::count());

        $debit = LedgerEntry::where('direction', 'debit')->first();
        $credit = LedgerEntry::where('direction', 'credit')->first();

        $this->assertSame($clearing->id, $debit->account_id);
        $this->assertSame(5000, $debit->amount_minor);
        $this->assertSame(-5000, $debit->balance_after_minor);

        $this->assertSame($account->id, $credit->account_id);
        $this->assertSame(5000, $credit->amount_minor);
        $this->assertSame(6000, $credit->balance_after_minor);
    }

    public function test_a_missing_clearing_account_fails_and_moves_no_money(): void
    {
        // The system accounts are deliberately not seeded here.
        $account = Account::factory()->create(['balance_minor' => 1000]);

        $this->postJson(self::URI, $this->body($account), $this->auth())
            ->assertStatus(500);

        $this->assertSame(0, Transfer::count());
        $this->assertSame(0, LedgerEntry::count());
        $this->assertSame(1000, $account->fresh()->balance_minor);
    }

    public function test_a_funding_credit_dispatches_one_notification(): void
    {
        Queue::fake();

        $this->seed(SystemAccountsSeeder::class);
        $account = Account::factory()->create();

        $this->postJson(self::URI, $this->body($account), $this->auth())->assertCreated();

        Queue::assertPushed(SendTransactionNotification::class, 1);
        Queue::assertPushed(
            SendTransactionNotification::class,
            fn (SendTransactionNotification $job) => $job->reference === 'gw-ref-1'
        );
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