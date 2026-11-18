<?php

namespace Tests\Feature;

use App\Models\Account;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class AccountModelTest extends TestCase
{
    use RefreshDatabase;

    public function test_factory_creates_an_account_that_can_be_reloaded(): void
    {
        $account = Account::factory()->create();

        $reloaded = Account::find($account->id);

        $this->assertNotNull($reloaded);
        $this->assertTrue(Str::isUuid($reloaded->id));
        $this->assertSame($account->owner_ref, $reloaded->owner_ref);
        $this->assertSame('NGN', $reloaded->currency);
        $this->assertSame(0, $reloaded->balance_minor);
        $this->assertFalse($reloaded->is_system);
        $this->assertFalse($reloaded->allow_negative);
    }
}