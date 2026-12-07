<?php

namespace App\Http\Controllers\Api;

use App\Exceptions\FundInactiveException;
use App\Exceptions\FundNotFoundException;
use App\Exceptions\InsufficientFundsException;
use App\Exceptions\InsufficientUnitsException;
use App\Http\Controllers\Controller;
use App\Http\Requests\StoreFundOrderRequest;
use App\Models\Account;
use App\Models\FundOrder;
use App\Services\FundService;
use App\Support\Money;
use Illuminate\Http\JsonResponse;

class FundOrderController extends Controller
{
    /**
     * The Idempotency-Key header (required by EnsureIdempotency) is the order's reference.
     */
    public function store(StoreFundOrderRequest $request, string $code, FundService $funds): JsonResponse
    {
        $data = $request->validated();

        $account = Account::findOrFail($data['account_id']);
        $reference = (string) $request->header('Idempotency-Key');

        try {
            $order = $data['type'] === 'redemption'
                ? $funds->redeem($account, $code, (string) $data['units'], $reference)
                : $funds->subscribe($account, $code, Money::normalize($data['amount_minor']), $reference);
        } catch (FundNotFoundException) {
            return response()->json([
                'message' => 'Fund not found.',
                'code' => 'fund_not_found',
            ], 404);
        } catch (FundInactiveException) {
            return response()->json([
                'message' => 'This fund is not accepting orders.',
                'code' => 'fund_inactive',
            ], 422);
        } catch (InsufficientFundsException) {
            return response()->json([
                'message' => 'Insufficient funds.',
                'code' => 'insufficient_funds',
            ], 422);
        } catch (InsufficientUnitsException) {
            return response()->json([
                'message' => 'Insufficient units.',
                'code' => 'insufficient_units',
            ], 422);
        }

        return response()->json($this->payload($order, $code), 201);
    }

    /**
     * @return array<string, mixed>
     */
    private function payload(FundOrder $order, string $fundCode): array
    {
        return [
            'id' => $order->id,
            'reference' => $order->reference,
            'fund_code' => $fundCode,
            'account_id' => $order->account_id,
            'type' => $order->type,
            'status' => $order->status,
            'amount_minor' => $order->amount_minor,
            'units' => $order->units,
            'order_date' => $order->order_date->toDateString(),
        ];
    }
}