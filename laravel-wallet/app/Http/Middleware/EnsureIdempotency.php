<?php

namespace App\Http\Middleware;

use App\Models\IdempotencyKey;
use Closure;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

class EnsureIdempotency
{
    public function handle(Request $request, Closure $next): Response
    {
        $key = $request->header('Idempotency-Key');

        if (! is_string($key) || trim($key) === '') {
            return response()->json([
                'message' => 'The Idempotency-Key header is required.',
                'code' => 'idempotency_key_required',
            ], 400);
        }

        if (mb_strlen($key) > 255) {
            return response()->json([
                'message' => 'The Idempotency-Key header must be at most 255 characters.',
                'code' => 'idempotency_key_invalid',
            ], 400);
        }

        $hash = $this->hashRequest($request);

        $record = $this->claim($key, $hash);

        // The key already exists: replay, reject or ask the client to wait.
        if ($record === null) {
            return $this->respondToExisting($key, $hash);
        }

        try {
            $response = $next($request);
        } catch (Throwable $e) {
            // Release the key so the client can retry.
            $record->delete();

            throw $e;
        }

        $this->finish($record, $response);

        return $response;
    }

    /**
     * Fingerprint of the request: method, URI (with query string) and raw body.
     */
    private function hashRequest(Request $request): string
    {
        return hash(
            'sha256',
            $request->method().' '.$request->getRequestUri()."\n".$request->getContent()
        );
    }

    /**
     * Try to take the key by inserting its row, locked and without a response.
     * The unique index on `key` makes this atomic: only one request can succeed.
     * Returns null when the key already exists.
     *
     * The insert runs in its own small transaction (a savepoint when one is already open),
     * so a conflict never poisons an outer transaction.
     */
    private function claim(string $key, string $hash): ?IdempotencyKey
    {
        try {
            return DB::transaction(fn () => IdempotencyKey::create([
                'key' => $key,
                'request_hash' => $hash,
                'locked_at' => now(),
            ]));
        } catch (UniqueConstraintViolationException) {
            return null;
        }
    }

    private function respondToExisting(string $key, string $hash): Response
    {
        $existing = IdempotencyKey::where('key', $key)->first();

        // No response yet means another request holds the key and is still running.
        // (A missing row means it was released a moment ago; the client should just retry.)
        if ($existing === null || $existing->response_code === null) {
            return response()->json([
                'message' => 'A request with this Idempotency-Key is still being processed.',
                'code' => 'idempotency_key_in_flight',
            ], 409);
        }

        // Same key, different request: never replay and never run the handler.
        if (! hash_equals($existing->request_hash, $hash)) {
            return response()->json([
                'message' => 'The Idempotency-Key was already used with a different request.',
                'code' => 'idempotency_key_mismatch',
            ], 422);
        }

        return response()
            ->json($existing->response_body, $existing->response_code)
            ->header('Idempotent-Replayed', 'true');
    }

    /**
     * Keep a successful (2xx) JSON response for replay and clear the lock.
     * Anything else releases the key, so a client can retry after fixing the problem.
     */
    private function finish(IdempotencyKey $record, Response $response): void
    {
        $status = $response->getStatusCode();
        $body = json_decode((string) $response->getContent(), true);

        if ($status >= 200 && $status < 300 && is_array($body)) {
            $record->update([
                'response_code' => $status,
                'response_body' => $body,
                'locked_at' => null,
            ]);

            return;
        }

        $record->delete();
    }
}