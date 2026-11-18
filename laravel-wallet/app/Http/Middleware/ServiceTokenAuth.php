<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class ServiceTokenAuth
{
    public function handle(Request $request, Closure $next): Response
    {
        $expected = (string) config('wallet.service_token');
        $provided = (string) $request->bearerToken();

        // Fail closed: with no token configured, or none sent, nobody gets in.
        // hash_equals() compares in constant time, so the check does not leak
        // how much of a guessed token was correct.
        if ($expected === '' || $provided === '' || ! hash_equals($expected, $provided)) {
            return response()->json([
                'message' => 'Unauthenticated.',
                'code' => 'unauthenticated',
            ], 401)->header('WWW-Authenticate', 'Bearer');
        }

        return $next($request);
    }
}