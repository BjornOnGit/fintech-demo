<?php

namespace Tests\Feature;

use App\Models\Transfer;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class TransferModelTest extends TestCase
{
    use RefreshDatabase;

    public function test_factory_creates_a_transfer(): void
    {
        $transfer = Transfer::factory()->create();

        $reloaded = Transfer::find($transfer->id);

        $this->assertNotNull($reloaded);
        $this->assertSame(Transfer::TYPE_INTERNAL, $reloaded->type);
        $this->assertSame(Transfer::STATUS_PENDING, $reloaded->status);
        $this->assertIsInt($reloaded->amount_minor);
    }

    public function test_duplicate_reference_throws_a_unique_violation(): void
    {
        Transfer::factory()->create(['reference' => 'ref-123']);

        $this->expectException(UniqueConstraintViolationException::class);

        Transfer::factory()->create(['reference' => 'ref-123']);
    }
}