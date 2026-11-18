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

class FundingCreditRaceTest extends TestCase
{
    // Separate processes can only see committed data, so this test cannot run inside the
    // transaction that RefreshDatabase wraps around the other tests. It truncates instead.
    use DatabaseTruncation;

    private const TOKEN = 'race-test-token';

    protected function tearDown(): void
    {
        // Leave the tables empty for the tests that run after this one.
        DB::statement('TRUNCATE TABLE ledger_entries, transfers, idempotency_keys, accounts CASCADE');

        parent::tearDown();
    }

    public function test_ten_parallel_calls_with_one_reference_credit_the_account_once(): void
    {
        $this->seed(SystemAccountsSeeder::class);

        $account = Account::factory()->create(['balance_minor' => 0]);
        $clearing = Account::where('owner_ref', SystemAccountsSeeder::FUNDING_CLEARING)->firstOrFail();

        $json = json_encode([
            'reference' => 'gw-race-1',
            'account_id' => $account->id,
            'amount_minor' => 5000,
        ]);

        // Every child boots Laravel first and then waits until this moment,
        // so all ten requests reach the database at the same time.
        $fireAt = microtime(true) + 4.0;

        // Each child sends the real request through the app's HTTP kernel and prints
        // the status code on the first line and the body after it.
        $script = sprintf(<<<'PHP'
require 'vendor/autoload.php';
$app = require 'bootstrap/app.php';
$kernel = $app->make(Illuminate\Contracts\Http\Kernel::class);
$kernel->bootstrap();
$wait = %F - microtime(true);
if ($wait > 0) { usleep((int) ($wait * 1000000)); }
$request = Illuminate\Http\Request::create('/api/internal/funding/credit', 'POST', [], [], [], [
    'CONTENT_TYPE' => 'application/json',
    'HTTP_ACCEPT' => 'application/json',
    'HTTP_AUTHORIZATION' => 'Bearer %s',
], %s);
$response = $kernel->handle($request);
echo $response->getStatusCode(), "\n", $response->getContent();
$kernel->terminate($request, $response);
PHP, $fireAt, self::TOKEN, var_export($json, true));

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
            'SERVICE_TOKEN' => self::TOKEN,
            // Keep the child processes away from Redis.
            'CACHE_STORE' => 'array',
            'QUEUE_CONNECTION' => 'sync',
        ];

        $results = Process::pool(function (Pool $pool) use ($script, $env) {
            for ($i = 0; $i < 10; $i++) {
                $pool->path(base_path())
                    ->env($env)
                    ->timeout(120)
                    ->command([PHP_BINARY, '-d', 'display_errors=0', '-r', $script]);
            }
        })->start()->wait();

        $responses = $results->collect()->map(function (ProcessResult $result) {
            [$status, $body] = array_pad(explode("\n", $result->output(), 2), 2, '');

            return [
                'exit' => $result->exitCode(),
                'status' => (int) $status,
                'body' => json_decode($body, true),
                'raw' => trim($result->output().$result->errorOutput()),
            ];
        });

        $report = $responses
            ->map(fn (array $r, $i) => "#{$i} exit {$r['exit']} status {$r['status']}: {$r['raw']}")
            ->implode("\n");

        $this->assertCount(10, $responses, $report);
        $this->assertTrue($responses->every(fn (array $r) => $r['exit'] === 0), $report);

        // Exactly one call created the credit (201). The other nine got the original back (200).
        $statuses = $responses->pluck('status')->countBy()->all();
        ksort($statuses);
        $this->assertSame([200 => 9, 201 => 1], $statuses, $report);

        // All ten answers describe the same transfer.
        $ids = $responses->pluck('body.id')->unique();
        $this->assertCount(1, $ids, $report);

        // One transfer, one pair of ledger entries, one credit.
        $this->assertSame(1, Transfer::count(), $report);
        $this->assertSame($ids->first(), Transfer::first()->id, $report);
        $this->assertSame(2, LedgerEntry::count(), $report);
        $this->assertSame(5000, $account->fresh()->balance_minor, $report);
        $this->assertSame(-5000, $clearing->fresh()->balance_minor, $report);
    }
}