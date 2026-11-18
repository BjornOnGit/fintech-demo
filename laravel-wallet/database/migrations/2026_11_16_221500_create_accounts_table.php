<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('accounts', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('owner_ref')->index();
            $table->char('currency', 3)->default('NGN');
            $table->bigInteger('balance_minor')->default(0);
            $table->boolean('is_system')->default(false);
            $table->boolean('allow_negative')->default(false);
            $table->timestamps();
        });

        DB::statement(
            'ALTER TABLE accounts ADD CONSTRAINT accounts_balance_non_negative CHECK (allow_negative OR balance_minor >= 0)'
        );
    }

    public function down(): void
    {
        Schema::dropIfExists('accounts');
    }
};