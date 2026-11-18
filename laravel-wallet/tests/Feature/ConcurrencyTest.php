<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\LedgerEntry;
use App\Models\Transfer;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Contracts\Process\ProcessResult;
use Illuminate\Foundation\Testing\DatabaseTruncation;
use Illuminate\Process\Pool;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Process;
use Tests\TestCase;

class ConcurrencyTest extends TestCase
{
    // Separate processes can only see committed data, so this test cannot run inside the
    // transaction that RefreshDatabase wraps around the other tests. It truncates instead.
    use DatabaseTruncation;

    protected function tearDown(): void
    {
        // Leave the tables empty for the tests that run after this one.
        DB::statement('TRUNCATE TABLE ledger_entries, transfers, idempotency_keys, accounts CASCADE');

        parent::tearDown();
    }

    public function test_twenty_parallel_debits_never_overdraw_an_account(): void
    {
        $this->seed(SystemAccountsSeeder::class);

        $account = Account::factory()->create(['balance_minor' => 1000]);
        $clearing = Account::where('owner_ref', SystemAccountsSeeder::FUNDING_CLEARING)->firstOrFail();

        // The child processes must use the same database as this test.
        $db = config('database.connections.pgsql');
        $env = [
            'APP_ENV' => 'testing',
            'DB_CONNECTION' => 'pgsql',
            'DB_HOST' => (string) $db['host'],
            'DB_PORT' => (string) $db['port'],
            'DB_DATABASE' => (string) $db['database'],
            'DB_USERNAME' => (string) $db['username'],
            'DB_PASSWORD' => (string) $db['password'],
            // Keep the child processes away from Redis.
            'CACHE_STORE' => 'array',
            'QUEUE_CONNECTION' => 'sync',
        ];

        $results = Process::pool(function (Pool $pool) use ($account, $env) {
            for ($i = 0; $i < 20; $i++) {
                $pool->path(base_path())
                    ->env($env)
                    ->timeout(120)
                    ->command([PHP_BINARY, 'artisan', 'wallet:debit', $account->id, '100']);
            }
        })->start()->wait();

        $all = $results->collect();

        $report = $all
            ->map(fn (ProcessResult $r, $i) => "#{$i} exit {$r->exitCode()}: ".trim($r->output().$r->errorOutput()))
            ->implode("\n");

        $succeeded = $all->filter(fn (ProcessResult $r) => $r->successful());
        $failed = $all->reject(fn (ProcessResult $r) => $r->successful());

        // Exactly 10 debits of 100 fit into 1,000 kobo.
        $this->assertCount(20, $all, $report);
        $this->assertSame(10, $succeeded->count(), $report);
        $this->assertSame(10, $failed->count(), $report);

        // The other ten were refused for lack of funds, not lost to a crash or a deadlock.
        foreach ($failed as $result) {
            $this->assertSame(1, $result->exitCode(), $report);
            $this->assertStringContainsString('Insufficient funds', $result->output().$result->errorOutput(), $report);
        }

        // The balance is exactly 0, never negative, and the money all went to the clearing account.
        $this->assertSame(0, $account->fresh()->balance_minor, $report);
        $this->assertSame(1000, $clearing->fresh()->balance_minor, $report);

        // Only the successful debits left any trace.
        $this->assertSame(10, Transfer::count(), $report);
        $this->assertSame(20, LedgerEntry::count(), $report);

        // No lost updates: each debit saw a different balance, 900 down to 0, and none went negative.
        $balancesAfter = LedgerEntry::where('account_id', $account->id)
            ->orderBy('balance_after_minor')
            ->pluck('balance_after_minor')
            ->all();

        $this->assertEquals(range(0, 900, 100), $balancesAfter, $report);
    }
}