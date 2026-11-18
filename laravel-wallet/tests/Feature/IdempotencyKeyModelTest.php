<?php

namespace Tests\Feature;

use App\Models\IdempotencyKey;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class IdempotencyKeyModelTest extends TestCase
{
    use RefreshDatabase;

    public function test_id_is_a_uuid(): void
    {
        $record = IdempotencyKey::create([
            'key' => 'key-1',
            'request_hash' => hash('sha256', 'body'),
        ]);

        $this->assertTrue(Str::isUuid($record->id));
    }

    public function test_duplicate_key_throws_a_unique_violation(): void
    {
        IdempotencyKey::create([
            'key' => 'same-key',
            'request_hash' => hash('sha256', 'a'),
        ]);

        $this->expectException(UniqueConstraintViolationException::class);

        IdempotencyKey::create([
            'key' => 'same-key',
            'request_hash' => hash('sha256', 'b'),
        ]);
    }
}