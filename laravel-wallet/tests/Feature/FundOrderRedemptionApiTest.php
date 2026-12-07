<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\Fund;
use App\Models\FundHolding;
use App\Models\FundOrder;
use App\Models\FundUnitEntry;
use App\Models\Transfer;
use Carbon\Carbon;
use Database\Seeders\FundSeeder;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

class FundOrderRedemptionApiTest extends TestCase
{
    use RefreshDatabase;

    private Fund $fund;

    private Account $user;

    protected function setUp(): void
    {
        parent::setUp();

        Queue::fake();
        $this->seed(SystemAccountsSeeder::class);
        $this->seed(FundSeeder::class);

        $this->fund = Fund::where('code', 'DEMO-MMF')->firstOrFail();
        $this->user = Account::factory()->create(['balance_minor' => 1000]);

        FundHolding::create([
            'account_id' => $this->user->id,
            'fund_id' => $this->fund->id,
            'units' => '100',
        ]);
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function body(array $overrides = []): array
    {
        return array_merge([
            'type' => 'redemption',
            'account_id' => $this->user->id,
            'units' => '40.5',
        ], $overrides);
    }

    /**
     * @param  array<string, mixed>  $body
     */
    private function order(array $body, ?string $key = 'order-key', string $code = 'DEMO-MMF'): TestResponse
    {
        return $this->postJson("/api/funds/{$code}/orders", $body, $key === null ? [] : ['Idempotency-Key' => $key]);
    }

    private function assertNothingMoved(): void
    {
        $this->assertSame(0, FundOrder::count());
        $this->assertSame('100.000000', FundHolding::firstOrFail()->units);
        $this->assertSame(1000, $this->user->fresh()->balance_minor);
        $this->assertSame(0, Transfer::count());
        $this->assertSame(0, FundUnitEntry::count());
    }

    public function test_creates_a_pending_redemption_order(): void
    {
        $this->travelTo(Carbon::parse('2026-12-01 13:00:00'));

        $response = $this->order($this->body())->assertCreated();

        $id = $response->json('id');
        $this->assertTrue(Str::isUuid($id));

        $response->assertExactJson([
            'id' => $id,
            'reference' => 'order-key',
            'fund_code' => 'DEMO-MMF',
            'account_id' => $this->user->id,
            'type' => 'redemption',
            'status' => 'pending',
            'amount_minor' => null,
            'units' => '40.500000',
            'order_date' => '2026-12-01',
        ]);

        // Nothing moves until the order is priced.
        $this->assertSame(1, FundOrder::count());
        $this->assertSame('100.000000', FundHolding::firstOrFail()->units);
        $this->assertSame(1000, $this->user->fresh()->balance_minor);
        $this->assertSame(0, Transfer::count());
    }

    public function test_accepts_units_sent_as_an_integer(): void
    {
        $this->order($this->body(['units' => 40]))
            ->assertCreated()
            ->assertJson(['units' => '40.000000']);
    }

    public function test_over_redemption_returns_422_and_releases_the_key(): void
    {
        $this->order($this->body(['units' => '100.000001']))
            ->assertStatus(422)
            ->assertExactJson([
                'message' => 'Insufficient units.',
                'code' => 'insufficient_units',
            ]);

        $this->assertNothingMoved();

        // The failed request released its key, so the same key works once the request is valid.
        $this->order($this->body(['units' => '100']))->assertCreated();

        $this->assertSame(1, FundOrder::count());
    }

    public function test_pending_redemptions_reduce_what_can_still_be_redeemed(): void
    {
        $this->order($this->body(['units' => '60']), 'key-a')->assertCreated();

        $this->order($this->body(['units' => '41']), 'key-b')
            ->assertStatus(422)
            ->assertJson(['code' => 'insufficient_units']);

        $this->order($this->body(['units' => '40']), 'key-c')->assertCreated();

        $this->assertSame(2, FundOrder::count());
    }

    public function test_redeeming_without_any_holding_returns_422(): void
    {
        FundHolding::query()->delete();

        $this->order($this->body())
            ->assertStatus(422)
            ->assertJson(['code' => 'insufficient_units']);

        $this->assertSame(0, FundOrder::count());
    }

    public function test_replaying_the_same_key_and_body_returns_the_same_order(): void
    {
        $first = $this->order($this->body())->assertCreated();
        $second = $this->order($this->body())->assertCreated()->assertHeader('Idempotent-Replayed', 'true');

        $this->assertSame($first->json('id'), $second->json('id'));
        $this->assertSame(1, FundOrder::count());
    }

    public function test_requires_an_idempotency_key(): void
    {
        $this->order($this->body(), null)
            ->assertStatus(400)
            ->assertJson(['code' => 'idempotency_key_required']);

        $this->assertNothingMoved();
    }

    public function test_a_redemption_needs_units_and_must_not_send_an_amount(): void
    {
        $this->order($this->body(['units' => null]))
            ->assertStatus(422)->assertJsonValidationErrors(['units']);

        $this->order(['type' => 'redemption', 'account_id' => $this->user->id])
            ->assertStatus(422)->assertJsonValidationErrors(['units']);

        $this->order($this->body(['amount_minor' => 1000]))
            ->assertStatus(422)->assertJsonValidationErrors(['amount_minor']);

        $this->assertNothingMoved();
    }

    public function test_a_subscription_must_not_send_units(): void
    {
        $this->order([
            'type' => 'subscription',
            'account_id' => $this->user->id,
            'amount_minor' => 1000,
            'units' => '5',
        ])->assertStatus(422)->assertJsonValidationErrors(['units']);

        $this->assertNothingMoved();
    }

    public function test_rejects_invalid_units(): void
    {
        // Leading and trailing spaces are not in this list: Laravel's TrimStrings middleware
        // removes them before validation, so ' 5' arrives as '5', which is valid.
        $values = [
            '0', '0.000000', '-1', '-0.5', '1.1234567', 'abc', '1e3', '', '5 5', '1,5',
            '1234567890123456789', 40.5, true, null, [], 0, -3,
        ];

        foreach ($values as $units) {
            $response = $this->order($this->body(['units' => $units]));

            $this->assertSame(
                422,
                $response->status(),
                'These units were accepted: ' . var_export($units, true)
            );
            $response->assertJsonValidationErrors(['units']);
        }

        $this->assertNothingMoved();
    }

    public function test_rejects_a_float_written_in_the_json_body(): void
    {
        $body = sprintf('{"type":"redemption","account_id":"%s","units":40.0}', $this->user->id);

        $this->call('POST', '/api/funds/DEMO-MMF/orders', [], [], [], [
            'CONTENT_TYPE' => 'application/json',
            'HTTP_ACCEPT' => 'application/json',
            'HTTP_IDEMPOTENCY_KEY' => 'order-key',
        ], $body)
            ->assertStatus(422)
            ->assertJsonValidationErrors(['units']);

        $this->assertNothingMoved();
    }

    public function test_returns_404_for_an_unknown_fund(): void
    {
        $this->order($this->body(), 'order-key', 'NOPE')
            ->assertStatus(404)
            ->assertExactJson([
                'message' => 'Fund not found.',
                'code' => 'fund_not_found',
            ]);

        $this->assertNothingMoved();
    }

    public function test_redemption_is_allowed_from_an_inactive_fund(): void
    {
        $this->fund->update(['status' => Fund::STATUS_INACTIVE]);

        $this->order($this->body())->assertCreated();

        $this->assertSame(1, FundOrder::count());
    }
}