<?php

namespace Tests\Feature;

use App\Exceptions\InsufficientFundsException;
use App\Jobs\SendTransactionNotification;
use App\Models\Account;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use App\Services\TransferService;
use Illuminate\Contracts\Bus\Dispatcher;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Mockery\MockInterface;
use RuntimeException;
use Tests\TestCase;

class TransferServiceTest extends TestCase
{
    use RefreshDatabase;

    public function test_create_internal_posts_a_successful_transfer(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create(['balance_minor' => 1000]);

        $transfer = app(TransferService::class)->createInternal('ref-1', $from->id, $to->id, 1500);

        $this->assertSame(Transfer::STATUS_SUCCESS, $transfer->status);
        $this->assertSame(Transfer::TYPE_INTERNAL, $transfer->type);
        $this->assertSame('ref-1', $transfer->reference);
        $this->assertSame(1500, $transfer->amount_minor);
        $this->assertSame($from->id, $transfer->from_account_id);
        $this->assertSame($to->id, $transfer->to_account_id);

        $stored = Transfer::where('reference', 'ref-1')->first();
        $this->assertSame(Transfer::STATUS_SUCCESS, $stored->status);

        $this->assertSame(3500, $from->fresh()->balance_minor);
        $this->assertSame(2500, $to->fresh()->balance_minor);
        $this->assertSame(2, LedgerEntry::where('transfer_id', $transfer->id)->count());
    }

    public function test_failed_transfer_leaves_no_transfer_row_and_no_changes(): void
    {
        $from = Account::factory()->create(['balance_minor' => 1000]);
        $to = Account::factory()->create(['balance_minor' => 200]);

        try {
            app(TransferService::class)->createInternal('ref-fail', $from->id, $to->id, 5000);
            $this->fail('Expected InsufficientFundsException was not thrown.');
        } catch (InsufficientFundsException) {
            $this->assertSame(0, Transfer::where('reference', 'ref-fail')->count());
            $this->assertSame(0, LedgerEntry::count());
            $this->assertSame(1000, $from->fresh()->balance_minor);
            $this->assertSame(200, $to->fresh()->balance_minor);
        }
    }

    public function test_duplicate_reference_returns_the_existing_transfer_without_new_entries(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create(['balance_minor' => 1000]);
        $service = app(TransferService::class);

        $first = $service->createInternal('ref-dup', $from->id, $to->id, 1500);
        $second = $service->createInternal('ref-dup', $from->id, $to->id, 1500);

        $this->assertSame($first->id, $second->id);
        $this->assertSame(Transfer::STATUS_SUCCESS, $second->status);
        $this->assertSame(1, Transfer::where('reference', 'ref-dup')->count());

        // Exactly two ledger entries in total: one debit and one credit from the first call.
        $this->assertSame(2, LedgerEntry::count());

        // Money moved once, not twice.
        $this->assertSame(3500, $from->fresh()->balance_minor);
        $this->assertSame(2500, $to->fresh()->balance_minor);
    }

    public function test_a_successful_transfer_dispatches_one_notification(): void
    {
        Queue::fake();

        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create();

        app(TransferService::class)->createInternal('ref-notify', $from->id, $to->id, 1500);

        Queue::assertPushed(SendTransactionNotification::class, 1);
        Queue::assertPushed(
            SendTransactionNotification::class,
            fn (SendTransactionNotification $job) => $job->reference === 'ref-notify'
        );
    }

    public function test_a_failed_transfer_dispatches_no_notification(): void
    {
        Queue::fake();

        $from = Account::factory()->create(['balance_minor' => 1000]);
        $to = Account::factory()->create();

        try {
            app(TransferService::class)->createInternal('ref-nope', $from->id, $to->id, 5000);
            $this->fail('Expected InsufficientFundsException was not thrown.');
        } catch (InsufficientFundsException) {
            Queue::assertNothingPushed();
        }
    }

    public function test_a_duplicate_reference_does_not_dispatch_again(): void
    {
        Queue::fake();

        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create();
        $service = app(TransferService::class);

        $service->createInternal('ref-twice', $from->id, $to->id, 1500);
        $service->createInternal('ref-twice', $from->id, $to->id, 1500);

        Queue::assertPushed(SendTransactionNotification::class, 1);
    }

    public function test_a_failing_queue_does_not_undo_a_completed_transfer(): void
    {
        $from = Account::factory()->create(['balance_minor' => 5000]);
        $to = Account::factory()->create(['balance_minor' => 1000]);

        $this->mock(Dispatcher::class, function (MockInterface $mock) {
            $mock->shouldReceive('dispatch')->andThrow(new RuntimeException('queue is down'));
        });

        $transfer = app(TransferService::class)->createInternal('ref-queue-down', $from->id, $to->id, 1500);

        $this->assertSame(Transfer::STATUS_SUCCESS, $transfer->status);
        $this->assertSame(3500, $from->fresh()->balance_minor);
        $this->assertSame(2500, $to->fresh()->balance_minor);
        $this->assertSame(2, LedgerEntry::where('transfer_id', $transfer->id)->count());
    }
}