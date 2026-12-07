<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('fund_navs', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('fund_id')->constrained('funds');
            $table->date('nav_date');
            $table->decimal('nav_per_unit', 18, 6);
            $table->timestamps();

            $table->unique(['fund_id', 'nav_date']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('fund_navs');
    }
};