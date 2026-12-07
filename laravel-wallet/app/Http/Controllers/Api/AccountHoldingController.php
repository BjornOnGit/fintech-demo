<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Account;
use App\Models\FundHolding;
use Illuminate\Http\JsonResponse;

class AccountHoldingController extends Controller
{
    /**
     * The account's fund holdings with the fund code, sorted by code. Fully redeemed
     * holdings (0 units) are left out. System accounts are not public, so they are a 404.
     */
    public function __invoke(string $account): JsonResponse
    {
        $owner = Account::where('id', $account)->where('is_system', false)->firstOrFail();

        $holdings = FundHolding::query()
            ->join('funds', 'funds.id', '=', 'fund_holdings.fund_id')
            ->where('fund_holdings.account_id', $owner->id)
            ->where('fund_holdings.units', '>', 0)
            ->orderBy('funds.code')
            ->get(['funds.code as fund_code', 'fund_holdings.units'])
            ->map(fn (FundHolding $holding) => [
                'fund_code' => $holding->fund_code,
                'units' => $holding->units,
            ])
            ->values();

        return response()->json([
            'account_id' => $owner->id,
            'holdings' => $holdings,
        ]);
    }
}