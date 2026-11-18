<?php

namespace Tests\Feature;

use App\Http\Middleware\EnsureIdempotency;
use App\Models\IdempotencyKey;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Route;
use RuntimeException;
use Tests\TestCase;

class IdempotencyMiddlewareTest extends TestCase
{
    use RefreshDatabase;

    private int $handlerCalls = 0;

    /** @var array<string, bool>|null */
    private ?array $seenDuringHandler = null;

    protected function setUp(): void
    {
        parent::setUp();

        $this->handlerCalls = 0;
        $this->seenDuringHandler = null;

        // Dummy routes that exist only for these tests.
        Route::middleware(EnsureIdempotency::class)->group(function () {
            Route::post('/__test/idempotent', function () {
                $this->handlerCalls++;

                return response()->json(['ok' => true]);
            });

            // Returns the call count, so a replayed body can be told apart from a fresh one.
            Route::post('/__test/created', function () {
                $this->handlerCalls++;

                return response()->json(['call' => $this->handlerCalls], 201);
            });

            Route::post('/__test/rejects', function () {
                $this->handlerCalls++;

                return response()->json(['message' => 'Nope.'], 422);
            });

            Route::post('/__test/explodes', function () {
                $this->handlerCalls++;

                throw new RuntimeException('boom');
            });

            // Records what the key's row looks like while the handler is running.
            Route::post('/__test/inspect', function () {
                $this->handlerCalls++;

                $row = IdempotencyKey::where('key', 'key-inspect')->first();

                $this->seenDuringHandler = [
                    'exists' => $row !== null,
                    'locked' => $row !== null && $row->locked_at !== null,
                    'has_response' => $row !== null && $row->response_code !== null,
                ];

                return response()->json(['ok' => true], 201);
            });
        });
    }

    public function test_returns_400_when_the_header_is_missing(): void
    {
        $this->postJson('/__test/idempotent')
            ->assertStatus(400)
            ->assertExactJson([
                'message' => 'The Idempotency-Key header is required.',
                'code' => 'idempotency_key_required',
            ]);

        $this->assertSame(0, $this->handlerCalls);
    }

    public function test_returns_400_when_the_header_is_blank(): void
    {
        foreach (['', '   '] as $blank) {
            $this->withHeaders(['Idempotency-Key' => $blank])
                ->postJson('/__test/idempotent')
                ->assertStatus(400)
                ->assertJson(['code' => 'idempotency_key_required']);
        }

        $this->assertSame(0, $this->handlerCalls);
    }

    public function test_passes_the_request_through_when_the_header_is_present(): void
    {
        $this->withHeaders(['Idempotency-Key' => 'key-123'])
            ->postJson('/__test/idempotent')
            ->assertOk()
            ->assertExactJson(['ok' => true]);

        $this->assertSame(1, $this->handlerCalls);
    }

    public function test_rejects_a_key_longer_than_255_characters(): void
    {
        $this->postJson('/__test/created', [], ['Idempotency-Key' => str_repeat('a', 256)])
            ->assertStatus(400)
            ->assertExactJson([
                'message' => 'The Idempotency-Key header must be at most 255 characters.',
                'code' => 'idempotency_key_invalid',
            ]);

        $this->assertSame(0, $this->handlerCalls);

        // Exactly 255 characters is fine.
        $this->postJson('/__test/created', [], ['Idempotency-Key' => str_repeat('a', 255)])
            ->assertCreated();

        $this->assertSame(1, $this->handlerCalls);
    }

    public function test_stores_the_response_and_replays_it_without_running_the_handler_again(): void
    {
        $headers = ['Idempotency-Key' => 'key-1'];
        $body = ['amount_minor' => 100];

        $first = $this->postJson('/__test/created', $body, $headers)
            ->assertCreated()
            ->assertHeaderMissing('Idempotent-Replayed');

        $second = $this->postJson('/__test/created', $body, $headers)
            ->assertCreated()
            ->assertHeader('Idempotent-Replayed', 'true');

        // The handler ran once across the two identical requests.
        $this->assertSame(1, $this->handlerCalls);
        $this->assertSame($first->json(), $second->json());

        $this->assertSame(1, IdempotencyKey::count());

        $record = IdempotencyKey::where('key', 'key-1')->first();
        $this->assertSame(201, $record->response_code);
        $this->assertSame(['call' => 1], $record->response_body);
        $this->assertNotEmpty($record->request_hash);
    }

    public function test_different_keys_run_the_handler_separately(): void
    {
        $body = ['amount_minor' => 100];

        $this->postJson('/__test/created', $body, ['Idempotency-Key' => 'key-a'])
            ->assertCreated();

        $second = $this->postJson('/__test/created', $body, ['Idempotency-Key' => 'key-b'])
            ->assertCreated()
            ->assertHeaderMissing('Idempotent-Replayed');

        $this->assertSame(2, $this->handlerCalls);
        $this->assertSame(2, $second->json('call'));
        $this->assertSame(2, IdempotencyKey::count());
    }

    public function test_does_not_store_non_successful_responses(): void
    {
        $headers = ['Idempotency-Key' => 'key-fail'];

        $this->postJson('/__test/rejects', [], $headers)->assertStatus(422);

        $this->postJson('/__test/rejects', [], $headers)
            ->assertStatus(422)
            ->assertHeaderMissing('Idempotent-Replayed');

        // Nothing was stored, so the handler ran both times.
        $this->assertSame(2, $this->handlerCalls);
        $this->assertSame(0, IdempotencyKey::count());
    }

    public function test_same_key_with_a_different_body_returns_422_and_does_not_run_the_handler(): void
    {
        $headers = ['Idempotency-Key' => 'key-1'];

        $this->postJson('/__test/created', ['amount_minor' => 100], $headers)->assertCreated();

        $this->postJson('/__test/created', ['amount_minor' => 999], $headers)
            ->assertStatus(422)
            ->assertExactJson([
                'message' => 'The Idempotency-Key was already used with a different request.',
                'code' => 'idempotency_key_mismatch',
            ])
            ->assertHeaderMissing('Idempotent-Replayed');

        $this->assertSame(1, $this->handlerCalls);

        // The original record is untouched.
        $this->assertSame(1, IdempotencyKey::count());
        $this->assertSame(['call' => 1], IdempotencyKey::where('key', 'key-1')->first()->response_body);

        // And the original request still replays.
        $this->postJson('/__test/created', ['amount_minor' => 100], $headers)
            ->assertCreated()
            ->assertHeader('Idempotent-Replayed', 'true')
            ->assertJson(['call' => 1]);

        $this->assertSame(1, $this->handlerCalls);
    }

    public function test_same_key_on_a_different_endpoint_returns_422(): void
    {
        $headers = ['Idempotency-Key' => 'key-1'];

        $this->postJson('/__test/created', [], $headers)->assertCreated();

        $this->postJson('/__test/idempotent', [], $headers)
            ->assertStatus(422)
            ->assertJson(['code' => 'idempotency_key_mismatch']);

        $this->assertSame(1, $this->handlerCalls);
    }

    public function test_a_key_whose_first_attempt_failed_can_be_reused_with_a_different_body(): void
    {
        $headers = ['Idempotency-Key' => 'key-retry'];

        // The first attempt fails, so nothing is stored under the key.
        $this->postJson('/__test/rejects', ['amount_minor' => 1], $headers)->assertStatus(422);

        // The client fixes the request and retries with the same key.
        $this->postJson('/__test/created', ['amount_minor' => 2], $headers)
            ->assertCreated()
            ->assertHeaderMissing('Idempotent-Replayed');

        $this->assertSame(2, $this->handlerCalls);
        $this->assertSame(1, IdempotencyKey::count());
    }

    public function test_returns_409_while_another_request_with_the_same_key_is_in_flight(): void
    {
        // A row that is locked and has no response yet: another request is still running.
        // The hash is deliberately not the real one, so this also shows that the 409 comes
        // before the body-mismatch check.
        IdempotencyKey::create([
            'key' => 'key-busy',
            'request_hash' => 'seeded-hash',
            'locked_at' => now(),
        ]);

        $this->postJson('/__test/created', ['amount_minor' => 100], ['Idempotency-Key' => 'key-busy'])
            ->assertStatus(409)
            ->assertExactJson([
                'message' => 'A request with this Idempotency-Key is still being processed.',
                'code' => 'idempotency_key_in_flight',
            ])
            ->assertHeaderMissing('Idempotent-Replayed');

        $this->assertSame(0, $this->handlerCalls);

        // The seeded row is untouched.
        $row = IdempotencyKey::where('key', 'key-busy')->first();
        $this->assertNull($row->response_code);
        $this->assertNotNull($row->locked_at);
        $this->assertSame(1, IdempotencyKey::count());
    }

    public function test_holds_the_lock_while_the_handler_runs_and_stores_the_response_afterwards(): void
    {
        $this->postJson('/__test/inspect', [], ['Idempotency-Key' => 'key-inspect'])
            ->assertCreated();

        // While the handler ran, the key was already claimed and had no response.
        $this->assertSame(
            ['exists' => true, 'locked' => true, 'has_response' => false],
            $this->seenDuringHandler
        );

        // Afterwards the response is stored and the lock is cleared.
        $row = IdempotencyKey::where('key', 'key-inspect')->first();
        $this->assertSame(201, $row->response_code);
        $this->assertSame(['ok' => true], $row->response_body);
        $this->assertNull($row->locked_at);
    }

    public function test_releases_the_lock_when_the_handler_fails(): void
    {
        $headers = ['Idempotency-Key' => 'key-boom'];

        $this->postJson('/__test/explodes', [], $headers)->assertStatus(500);

        // The lock row was removed, so the key is not stuck.
        $this->assertSame(0, IdempotencyKey::count());

        $this->postJson('/__test/created', [], $headers)
            ->assertCreated()
            ->assertHeaderMissing('Idempotent-Replayed');

        $this->assertSame(2, $this->handlerCalls);
    }
}