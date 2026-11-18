<?php

namespace App\Http\Requests;

use App\Support\Money;
use Closure;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;
use InvalidArgumentException;

class FundingCreditRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /**
     * Only customer accounts can be credited. System accounts never are.
     *
     * @return array<string, array<int, mixed>>
     */
    public function rules(): array
    {
        return [
            'reference' => ['required', 'string', 'max:255'],
            'account_id' => [
                'bail',
                'required',
                'uuid',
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