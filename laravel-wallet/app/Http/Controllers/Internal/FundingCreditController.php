<?php

namespace App\Http\Controllers\Internal;

use App\Exceptions\ReferenceConflictException;
use App\Http\Controllers\Controller;
use App\Http\Requests\FundingCreditRequest;
use App\Services\TransferService;
use App\Support\Money;
use Illuminate\Http\JsonResponse;

class FundingCreditController extends Controller
{
    public function __invoke(FundingCreditRequest $request, TransferService $transfers): JsonResponse
    {
        $data = $request->validated();

        try {
            $transfer = $transfers->createFunding(
                $data['reference'],
                $data['account_id'],
                Money::normalize($data['amount_minor']),
            );
        } catch (ReferenceConflictException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'code' => 'reference_conflict',
            ], 409);
        }

        // 201 for a new credit, 200 when the reference was already processed.
        return response()->json([
            'id' => $transfer->id,
            'reference' => $transfer->reference,
            'type' => $transfer->type,
            'status' => $transfer->status,
            'from_account_id' => $transfer->from_account_id,
            'to_account_id' => $transfer->to_account_id,
            'amount_minor' => $transfer->amount_minor,
        ], $transfer->wasRecentlyCreated ? 201 : 200);
    }
}