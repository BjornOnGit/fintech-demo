<?php

namespace App\Http\Controllers\Internal;

use App\Http\Controllers\Controller;
use App\Http\Requests\StoreFundNavRequest;
use App\Models\Fund;
use App\Models\FundNav;
use App\Services\FundService;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\DB;

class FundNavController extends Controller
{
    public function __invoke(StoreFundNavRequest $request, string $code, FundService $funds): JsonResponse
    {
        $data = $request->validated();

        $fund = Fund::where('code', $code)->first();

        if ($fund === null) {
            return response()->json([
                'message' => 'Fund not found.',
                'code' => 'fund_not_found',
            ], 404);
        }

        try {
            // The transaction makes the insert a savepoint when one is already open,
            // so a duplicate never poisons an outer transaction.
            $nav = DB::transaction(fn () => FundNav::create([
                'fund_id' => $fund->id,
                'nav_date' => $data['nav_date'],
                'nav_per_unit' => (string) $data['nav_per_unit'],
            ]));
        } catch (UniqueConstraintViolationException) {
            return response()->json([
                'message' => 'A NAV for this date was already published.',
                'code' => 'nav_already_published',
            ], 409);
        }

        // The NAV is stored first. Pricing is safe to repeat (settled orders are skipped).
        $funds->priceOrders($fund, $data['nav_date']);

        return response()->json([
            'id' => $nav->id,
            'fund_code' => $fund->code,
            'nav_date' => $nav->nav_date->toDateString(),
            'nav_per_unit' => $nav->nav_per_unit,
        ], 201);
    }
}