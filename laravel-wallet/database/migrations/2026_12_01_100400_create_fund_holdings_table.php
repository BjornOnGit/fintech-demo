<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('fund_holdings', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('account_id')->constrained('accounts');
            $table->foreignUuid('fund_id')->constrained('funds');
            $table->decimal('units', 24, 6);
            $table->timestamps();

            $table->unique(['account_id', 'fund_id']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('fund_holdings');
    }
};