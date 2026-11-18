<?php

namespace Tests\Feature;

use App\Http\Middleware\ServiceTokenAuth;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

class ServiceTokenAuthTest extends TestCase
{
    private const TOKEN = 'secret-service-token';

    private int $handlerCalls = 0;

    protected function setUp(): void
    {
        parent::setUp();

        $this->handlerCalls = 0;

        config(['wallet.service_token' => self::TOKEN]);

        // Dummy route that exists only for these tests.
        Route::middleware(ServiceTokenAuth::class)
            ->get('/__test/internal', function () {
                $this->handlerCalls++;

                return response()->json(['ok' => true]);
            });
    }

    public function test_returns_401_without_a_token(): void
    {
        $this->getJson('/__test/internal')
            ->assertStatus(401)
            ->assertExactJson([
                'message' => 'Unauthenticated.',
                'code' => 'unauthenticated',
            ]);

        $this->assertSame(0, $this->handlerCalls);
    }

    public function test_returns_401_with_a_wrong_token(): void
    {
        $this->getJson('/__test/internal', ['Authorization' => 'Bearer not-the-token'])
            ->assertStatus(401)
            ->assertJson(['code' => 'unauthenticated']);

        $this->assertSame(0, $this->handlerCalls);
    }

    public function test_returns_401_with_a_token_that_is_almost_right(): void
    {
        $almostRight = [
            self::TOKEN.'x',
            substr(self::TOKEN, 0, -1),
            strtoupper(self::TOKEN),
        ];

        foreach ($almostRight as $token) {
            $this->getJson('/__test/internal', ['Authorization' => 'Bearer '.$token])
                ->assertStatus(401);
        }

        $this->assertSame(0, $this->handlerCalls);
    }

    public function test_returns_401_when_the_token_is_not_sent_as_a_bearer_token(): void
    {
        $this->getJson('/__test/internal', ['Authorization' => 'Basic '.self::TOKEN])
            ->assertStatus(401);

        $this->getJson('/__test/internal', ['Authorization' => self::TOKEN])
            ->assertStatus(401);

        $this->assertSame(0, $this->handlerCalls);
    }

    public function test_returns_200_with_the_right_token(): void
    {
        $this->getJson('/__test/internal', ['Authorization' => 'Bearer '.self::TOKEN])
            ->assertOk()
            ->assertExactJson(['ok' => true]);

        $this->assertSame(1, $this->handlerCalls);
    }

    public function test_sends_a_www_authenticate_header_with_the_401(): void
    {
        $this->getJson('/__test/internal')
            ->assertStatus(401)
            ->assertHeader('WWW-Authenticate', 'Bearer');
    }

    public function test_fails_closed_when_no_service_token_is_configured(): void
    {
        foreach (['', null] as $configured) {
            config(['wallet.service_token' => $configured]);

            // An empty bearer token must not match an empty configured token.
            $this->getJson('/__test/internal', ['Authorization' => 'Bearer '])
                ->assertStatus(401);

            $this->getJson('/__test/internal')
                ->assertStatus(401);
        }

        $this->assertSame(0, $this->handlerCalls);
    }
}