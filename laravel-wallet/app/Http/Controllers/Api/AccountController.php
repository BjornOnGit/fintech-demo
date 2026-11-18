<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Requests\StoreAccountRequest;
use App\Models\Account;
use Illuminate\Http\JsonResponse;

class AccountController extends Controller
{
    public function store(StoreAccountRequest $request): JsonResponse
    {
        $account = Account::create($request->safe()->only(['owner_ref', 'currency']));

        // Reload so database defaults (currency, balance) appear in the response.
        $account->refresh();

        return response()->json([
            'id' => $account->id,
            'owner_ref' => $account->owner_ref,
            'currency' => $account->currency,
            'balance_minor' => $account->balance_minor,
        ], 201);
    }

    public function show(Account $account): JsonResponse
    {
        return response()->json([
            'id' => $account->id,
            'owner_ref' => $account->owner_ref,
            'currency' => $account->currency,
            'balance_minor' => $account->balance_minor,
        ]);
    }

    /**
     * Look up a customer account by owner_ref (phone number).
     * owner_ref is not unique, so the oldest matching account wins
     * (created_at, then lowest id). System accounts are never returned.
     */
    public function byOwner(string $ownerRef): JsonResponse
    {
        $account = Account::query()
            ->where('owner_ref', $ownerRef)
            ->where('is_system', false)
            ->orderBy('created_at')
            ->orderBy('id')
            ->firstOrFail();

        return $this->show($account);
    }

    /**
     * Paginated ledger entries for an account, newest first
     * (created_at desc, then id desc as a tiebreaker).
     */
    public function entries(Account $account): JsonResponse
    {
        $entries = $account->ledgerEntries()
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->paginate(config('wallet.entries_per_page'));

        return response()->json($entries);
    }
}