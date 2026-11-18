<?php

namespace App\Http\Controllers\Api;

use App\Exceptions\InsufficientFundsException;
use App\Http\Controllers\Controller;
use App\Http\Requests\StoreTransferRequest;
use App\Models\Transfer;
use App\Services\TransferService;
use App\Support\Money;
use Illuminate\Http\JsonResponse;

class TransferController extends Controller
{
    public function store(StoreTransferRequest $request, TransferService $transfers): JsonResponse
    {
        $data = $request->validated();

        try {
            $transfer = $transfers->createInternal(
                $data['reference'],
                $data['from_account_id'],
                $data['to_account_id'],
                Money::normalize($data['amount_minor']),
            );
        } catch (InsufficientFundsException) {
            return response()->json([
                'message' => 'Insufficient funds.',
                'code' => 'insufficient_funds',
            ], 422);
        }

        // 201 for a new transfer, 200 when the reference already existed.
        return response()->json(
            $this->payload($transfer),
            $transfer->wasRecentlyCreated ? 201 : 200
        );
    }

    public function show(string $reference): JsonResponse
    {
        $transfer = Transfer::where('reference', $reference)->firstOrFail();

        return response()->json($this->payload($transfer));
    }

    /**
     * @return array<string, mixed>
     */
    private function payload(Transfer $transfer): array
    {
        return [
            'id' => $transfer->id,
            'reference' => $transfer->reference,
            'type' => $transfer->type,
            'status' => $transfer->status,
            'from_account_id' => $transfer->from_account_id,
            'to_account_id' => $transfer->to_account_id,
            'amount_minor' => $transfer->amount_minor,
        ];
    }
}