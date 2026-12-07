<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\Fund;
use App\Models\FundOrder;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use Carbon\Carbon;
use Database\Seeders\FundSeeder;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

class FundOrderApiTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        Queue::fake();
        $this->seed(SystemAccountsSeeder::class);
        $this->seed(FundSeeder::class);
    }

    private function pool(): Account
    {
        return Account::where('owner_ref', SystemAccountsSeeder::FUND_POOL)->firstOrFail();
    }

    private function user(int $balance = 500000): Account
    {
        return Account::factory()->create(['balance_minor' => $balance]);
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function body(Account $account, array $overrides = []): array
    {
        return array_merge([
            'type' => 'subscription',
            'account_id' => $account->id,
            'amount_minor' => 100000,
        ], $overrides);
    }

    /**
     * @param  array<string, mixed>  $body
     */
    private function order(array $body, ?string $key = 'order-key', string $code = 'DEMO-MMF'): TestResponse
    {
        return $this->postJson("/api/funds/{$code}/orders", $body, $key === null ? [] : ['Idempotency-Key' => $key]);
    }

    private function assertNothingWritten(Account $user, int $balance = 500000): void
    {
        $this->assertSame($balance, $user->fresh()->balance_minor);
        $this->assertSame(0, $this->pool()->balance_minor);
        $this->assertSame(0, Transfer::count());
        $this->assertSame(0, LedgerEntry::count());
        $this->assertSame(0, FundOrder::count());
    }

    public function test_creates_a_subscription_order(): void
    {
        $this->travelTo(Carbon::parse('2026-12-01 13:00:00'));
        $user = $this->user();

        $response = $this->order($this->body($user))->assertCreated();

        $id = $response->json('id');
        $this->assertTrue(Str::isUuid($id));

        $response->assertExactJson([
            'id' => $id,
            'reference' => 'order-key',
            'fund_code' => 'DEMO-MMF',
            'account_id' => $user->id,
            'type' => 'subscription',
            'status' => 'pending',
            'amount_minor' => 100000,
            'units' => null,
            'order_date' => '2026-12-01',
        ]);

        $this->assertSame(400000, $user->fresh()->balance_minor);
        $this->assertSame(100000, $this->pool()->balance_minor);
        $this->assertSame(1, FundOrder::count());
        $this->assertSame(1, Transfer::where('reference', 'order-key')->count());
    }

    public function test_replaying_the_same_key_and_body_returns_the_same_order_without_charging_twice(): void
    {
        $user = $this->user();
        $body = $this->body($user);

        $first = $this->order($body)->assertCreated();
        $second = $this->order($body)->assertCreated()->assertHeader('Idempotent-Replayed', 'true');

        $this->assertSame($first->json('id'), $second->json('id'));
        $this->assertSame(1, FundOrder::count());
        $this->assertSame(1, Transfer::count());
        $this->assertSame(2, LedgerEntry::count());
        $this->assertSame(400000, $user->fresh()->balance_minor);
        $this->assertSame(100000, $this->pool()->balance_minor);
    }

    public function test_the_same_key_with_a_different_body_is_rejected(): void
    {
        $user = $this->user();

        $this->order($this->body($user))->assertCreated();

        $this->order($this->body($user, ['amount_minor' => 200000]))
            ->assertStatus(422)
            ->assertExactJson([
                'message' => 'The Idempotency-Key was already used with a different request.',
                'code' => 'idempotency_key_mismatch',
            ]);

        $this->assertSame(1, FundOrder::count());
        $this->assertSame(400000, $user->fresh()->balance_minor);
    }

    public function test_requires_an_idempotency_key(): void
    {
        $user = $this->user();

        $this->order($this->body($user), null)
            ->assertStatus(400)
            ->assertJson(['code' => 'idempotency_key_required']);

        $this->assertNothingWritten($user);
    }

    public function test_requires_every_field(): void
    {
        $this->order([])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['type', 'account_id', 'amount_minor']);

        $this->assertSame(0, FundOrder::count());
    }

    public function test_rejects_invalid_amounts(): void
    {
        $user = $this->user();

        foreach ([0, -100, 10.5, 'abc', '10.5', '-5', true, null] as $amount) {
            $response = $this->order($this->body($user, ['amount_minor' => $amount]));

            $this->assertSame(
                422,
                $response->status(),
                'This amount was accepted: ' . var_export($amount, true)
            );
            $response->assertJsonValidationErrors(['amount_minor']);
        }

        $this->assertNothingWritten($user);
    }

    public function test_rejects_a_float_written_in_the_json_body(): void
    {
        $user = $this->user();

        $body = sprintf('{"type":"subscription","account_id":"%s","amount_minor":10.0}', $user->id);

        $this->call('POST', '/api/funds/DEMO-MMF/orders', [], [], [], [
            'CONTENT_TYPE' => 'application/json',
            'HTTP_ACCEPT' => 'application/json',
            'HTTP_IDEMPOTENCY_KEY' => 'order-key',
        ], $body)
            ->assertStatus(422)
            ->assertJsonValidationErrors(['amount_minor']);

        $this->assertNothingWritten($user);
    }

    public function test_accepts_an_amount_sent_as_an_integer_string(): void
    {
        $user = $this->user();

        $response = $this->order($this->body($user, ['amount_minor' => '100000']))->assertCreated();

        $this->assertSame(100000, $response->json('amount_minor'));
        $this->assertSame(400000, $user->fresh()->balance_minor);
    }

    public function test_rejects_unknown_malformed_and_system_accounts(): void
    {
        $user = $this->user();

        $this->order($this->body($user, ['account_id' => (string) Str::uuid()]))
            ->assertStatus(422)->assertJsonValidationErrors(['account_id']);

        $this->order($this->body($user, ['account_id' => 'not-a-uuid']))
            ->assertStatus(422)->assertJsonValidationErrors(['account_id']);

        $this->order($this->body($user, ['account_id' => $this->pool()->id]))
            ->assertStatus(422)->assertJsonValidationErrors(['account_id']);

        $this->assertNothingWritten($user);
    }

    public function test_rejects_an_unknown_type(): void
    {
        $user = $this->user();

        $this->order($this->body($user, ['type' => 'refund']))
            ->assertStatus(422)->assertJsonValidationErrors(['type']);

        $this->assertNothingWritten($user);
    }

    public function test_returns_404_for_an_unknown_fund(): void
    {
        $user = $this->user();

        $this->order($this->body($user), 'order-key', 'NOPE')
            ->assertStatus(404)
            ->assertExactJson([
                'message' => 'Fund not found.',
                'code' => 'fund_not_found',
            ]);

        $this->assertNothingWritten($user);
    }

    public function test_returns_422_for_an_inactive_fund(): void
    {
        $user = $this->user();
        Fund::where('code', 'DEMO-MMF')->update(['status' => Fund::STATUS_INACTIVE]);

        $this->order($this->body($user))
            ->assertStatus(422)
            ->assertExactJson([
                'message' => 'This fund is not accepting orders.',
                'code' => 'fund_inactive',
            ]);

        $this->assertNothingWritten($user);
    }

    public function test_returns_422_on_insufficient_funds_and_changes_nothing(): void
    {
        $user = $this->user(50000);

        $this->order($this->body($user))
            ->assertStatus(422)
            ->assertExactJson([
                'message' => 'Insufficient funds.',
                'code' => 'insufficient_funds',
            ]);

        $this->assertNothingWritten($user, 50000);
    }

    public function test_a_failed_request_releases_its_key(): void
    {
        $user = $this->user(50000);

        $this->order($this->body($user))->assertStatus(422);

        $user->update(['balance_minor' => 500000]);

        $this->order($this->body($user))->assertCreated();

        $this->assertSame(1, FundOrder::count());
        $this->assertSame(400000, $user->fresh()->balance_minor);
    }
}