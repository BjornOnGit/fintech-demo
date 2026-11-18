<?php

use App\Http\Controllers\Api\AccountController;
use App\Http\Controllers\Api\TransferController;
use App\Http\Controllers\Internal\FundingCreditController;
use App\Http\Middleware\EnsureIdempotency;
use App\Http\Middleware\ServiceTokenAuth;
use Illuminate\Support\Facades\Route;

Route::post('/accounts', [AccountController::class, 'store']);
Route::get('/accounts/by-owner/{ownerRef}', [AccountController::class, 'byOwner']);
Route::get('/accounts/{account}', [AccountController::class, 'show'])->whereUuid('account');
Route::get('/accounts/{account}/entries', [AccountController::class, 'entries'])->whereUuid('account');

Route::post('/transfers', [TransferController::class, 'store'])->middleware(EnsureIdempotency::class);
Route::get('/transfers/{reference}', [TransferController::class, 'show']);

// Service-to-service routes, protected by the shared service token.
Route::middleware(ServiceTokenAuth::class)->prefix('internal')->group(function () {
    Route::post('/funding/credit', FundingCreditController::class);
});