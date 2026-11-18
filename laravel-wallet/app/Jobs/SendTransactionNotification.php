<?php

namespace App\Jobs;

use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Support\Facades\Log;

class SendTransactionNotification implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable;

    public function __construct(public string $reference)
    {
        // If a database transaction is open when this job is dispatched,
        // wait for it to commit before the job is pushed to the queue.
        $this->afterCommit();
    }

    public function handle(): void
    {
        // A stand-in for sending an SMS or email.
        Log::info("Transaction notification: transfer {$this->reference} completed.");
    }
}