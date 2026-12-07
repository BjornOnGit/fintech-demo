<?php

namespace Tests\Feature;

use App\Models\Fund;
use App\Models\FundNav;
use Carbon\Carbon;
use Database\Seeders\FundSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

class FundNavApiTest extends TestCase
{
    use RefreshDatabase;

    private const TOKEN = 'secret-service-token';

    protected function setUp(): void
    {
        parent::setUp();

        config(['wallet.service_token' => self::TOKEN]);
        $this->seed(FundSeeder::class);
    }

    /**
     * @param  array<string, mixed>  $body
     */
    private function publish(array $body, bool $authenticated = true, string $code = 'DEMO-MMF'): TestResponse
    {
        return $this->postJson(
            "/api/internal/funds/{$code}/nav",
            $body,
            $authenticated ? ['Authorization' => 'Bearer '.self::TOKEN] : []
        );
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function body(array $overrides = []): array
    {
        return array_merge(['nav_date' => '2026-12-01', 'nav_per_unit' => '12.5'], $overrides);
    }

    public function test_returns_401_without_a_token(): void
    {
        $this->publish($this->body(), false)
            ->assertStatus(401)
            ->assertJson(['code' => 'unauthenticated']);

        $this->assertSame(0, FundNav::count());
    }

    public function test_returns_401_with_a_wrong_token(): void
    {
        $this->postJson('/api/internal/funds/DEMO-MMF/nav', $this->body(), ['Authorization' => 'Bearer wrong-token'])
            ->assertStatus(401)
            ->assertJson(['code' => 'unauthenticated']);

        $this->assertSame(0, FundNav::count());
    }

    public function test_authentication_is_checked_before_validation(): void
    {
        $this->publish([], false)->assertStatus(401);
    }

    public function test_requires_both_fields(): void
    {
        $this->publish([])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['nav_date', 'nav_per_unit']);
    }

    public function test_rejects_invalid_dates(): void
    {
        foreach (['2026-13-01', '2026-02-30', '12/01/2026', '2026-12-1', 'not-a-date', 20261201, null, ['x']] as $date) {
            $response = $this->publish($this->body(['nav_date' => $date]));

            $this->assertSame(
                422,
                $response->status(),
                'This date was accepted: ' . var_export($date, true)
            );
            $response->assertJsonValidationErrors(['nav_date']);
        }

        $this->assertSame(0, FundNav::count());
    }

    public function test_rejects_invalid_nav_values(): void
    {
        $values = [
            0, -1, '0', '0.0', '0.000000', '-1.5', '12.1234567', 'abc', '1e3',
            12.5, true, null, [], 1000000000000, '1000000000000',
        ];

        foreach ($values as $value) {
            $response = $this->publish($this->body(['nav_per_unit' => $value]));

            $this->assertSame(
                422,
                $response->status(),
                'This NAV was accepted: ' . var_export($value, true)
            );
            $response->assertJsonValidationErrors(['nav_per_unit']);
        }

        $this->assertSame(0, FundNav::count());
    }

    public function test_publishes_a_nav_and_returns_201(): void
    {
        $response = $this->publish($this->body())->assertCreated();

        $id = $response->json('id');
        $this->assertTrue(Str::isUuid($id));

        $response->assertExactJson([
            'id' => $id,
            'fund_code' => 'DEMO-MMF',
            'nav_date' => '2026-12-01',
            'nav_per_unit' => '12.500000',
        ]);

        $nav = FundNav::firstOrFail();
        $this->assertSame(Fund::where('code', 'DEMO-MMF')->value('id'), $nav->fund_id);
        $this->assertSame('2026-12-01', $nav->nav_date->toDateString());
        $this->assertSame('12.500000', $nav->nav_per_unit);
    }

    public function test_accepts_integers_and_decimals_up_to_six_places(): void
    {
        $cases = [
            [13, '13.000000'],
            ['12.123456', '12.123456'],
            ['0.000001', '0.000001'],
            [999999999999, '999999999999.000000'],
        ];

        foreach ($cases as $i => [$sent, $stored]) {
            $date = Carbon::parse('2026-12-01')->addDays($i)->toDateString();

            $this->publish($this->body(['nav_date' => $date, 'nav_per_unit' => $sent]))
                ->assertCreated()
                ->assertJson(['nav_per_unit' => $stored]);
        }

        $this->assertSame(4, FundNav::count());
    }

    public function test_a_duplicate_date_returns_409_and_keeps_the_first_nav(): void
    {
        $this->publish($this->body())->assertCreated();

        $this->publish($this->body(['nav_per_unit' => '99']))
            ->assertStatus(409)
            ->assertExactJson([
                'message' => 'A NAV for this date was already published.',
                'code' => 'nav_already_published',
            ]);

        $this->assertSame(1, FundNav::count());
        $this->assertSame('12.500000', FundNav::firstOrFail()->nav_per_unit);
    }

    public function test_the_same_date_for_a_different_fund_is_allowed(): void
    {
        Fund::factory()->create(['code' => 'OTHER-FUND']);

        $this->publish($this->body())->assertCreated();
        $this->publish($this->body(), true, 'OTHER-FUND')->assertCreated();

        $this->assertSame(2, FundNav::count());
    }

    public function test_returns_404_for_an_unknown_fund(): void
    {
        $this->publish($this->body(), true, 'NOPE')
            ->assertStatus(404)
            ->assertExactJson([
                'message' => 'Fund not found.',
                'code' => 'fund_not_found',
            ]);

        $this->assertSame(0, FundNav::count());
    }

    public function test_an_inactive_fund_can_still_receive_a_nav(): void
    {
        Fund::where('code', 'DEMO-MMF')->update(['status' => Fund::STATUS_INACTIVE]);

        $this->publish($this->body())->assertCreated();

        $this->assertSame(1, FundNav::count());
    }
}