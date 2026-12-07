<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('fund_orders', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('reference')->unique();
            $table->foreignUuid('account_id')->constrained('accounts');
            $table->foreignUuid('fund_id')->constrained('funds');
            $table->string('type');
            $table->bigInteger('amount_minor')->nullable();
            $table->decimal('units', 24, 6)->nullable();
            $table->string('status')->default('pending');
            $table->date('order_date');
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('fund_orders');
    }
};