<?php

namespace App\Http\Requests;

use App\Support\Money;
use Closure;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;
use InvalidArgumentException;

class StoreTransferRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /**
     * Only customer accounts may take part in a public transfer.
     * System accounts (FUNDING_CLEARING, FUND_POOL) are never valid here.
     *
     * @return array<string, array<int, mixed>>
     */
    public function rules(): array
    {
        return [
            'reference' => ['required', 'string', 'max:255'],
            'from_account_id' => [
                'bail',
                'required',
                'uuid',
                Rule::exists('accounts', 'id')->where('is_system', false),
            ],
            'to_account_id' => [
                'bail',
                'required',
                'uuid',
                'different:from_account_id',
                Rule::exists('accounts', 'id')->where('is_system', false),
            ],
            'amount_minor' => [
                'required',
                function (string $attribute, mixed $value, Closure $fail): void {
                    try {
                        Money::normalize($value);
                    } catch (InvalidArgumentException) {
                        $fail('The amount must be a positive integer in kobo.');
                    }
                },
            ],
        ];
    }
}