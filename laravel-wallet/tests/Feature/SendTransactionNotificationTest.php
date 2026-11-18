<?php

namespace Tests\Feature;

use App\Jobs\SendTransactionNotification;
use Illuminate\Support\Facades\Log;
use Tests\TestCase;

class SendTransactionNotificationTest extends TestCase
{
    public function test_it_logs_one_line_with_the_transfer_reference(): void
    {
        Log::shouldReceive('info')
            ->once()
            ->with('Transaction notification: transfer ref-123 completed.');

        (new SendTransactionNotification('ref-123'))->handle();
    }

    public function test_it_waits_for_the_database_transaction_to_commit(): void
    {
        $this->assertTrue((new SendTransactionNotification('ref-123'))->afterCommit);
    }
}