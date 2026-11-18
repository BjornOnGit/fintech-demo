<?php

namespace Tests\Feature;

use App\Models\Account;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class AccountConstraintTest extends TestCase
{
    use RefreshDatabase;

    public function test_normal_account_cannot_have_a_negative_balance(): void
    {
        $this->expectException(QueryException::class);

        Account::factory()->create(['balance_minor' => -1]);
    }

    public function test_account_with_allow_negative_can_go_negative(): void
    {
        $account = Account::factory()->create([
            'allow_negative' => true,
            'balance_minor' => -500,
        ]);

        $this->assertSame(-500, Account::find($account->id)->balance_minor);
    }
}