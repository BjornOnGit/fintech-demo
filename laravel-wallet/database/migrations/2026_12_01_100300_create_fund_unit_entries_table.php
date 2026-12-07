<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('fund_unit_entries', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('order_id')->constrained('fund_orders');
            $table->foreignUuid('account_id')->constrained('accounts');
            $table->foreignUuid('fund_id')->constrained('funds');
            $table->decimal('units_delta', 24, 6);
            $table->timestamp('created_at', 6)->useCurrent();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('fund_unit_entries');
    }
};