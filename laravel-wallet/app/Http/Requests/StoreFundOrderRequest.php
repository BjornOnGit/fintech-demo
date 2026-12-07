<?php

namespace App\Http\Requests;

use App\Support\Money;
use Closure;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;
use InvalidArgumentException;

class StoreFundOrderRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /**
     * A subscription sends amount_minor (kobo); a redemption sends units. Never both.
     *
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return [
            'type' => ['required', 'string', 'in:subscription,redemption'],
            'account_id' => [
                'bail',
                'required',
                'uuid',
                Rule::exists('accounts', 'id')->where('is_system', false),
            ],
            'amount_minor' => [
                'prohibited_if:type,redemption',
                Rule::requiredIf(fn () => $this->input('type') !== 'redemption'),
                function (string $attribute, mixed $value, Closure $fail): void {
                    $message = 'The amount minor must be a positive whole number of kobo.';

                    if (is_bool($value) || (! is_int($value) && ! is_string($value))) {
                        $fail($message);

                        return;
                    }

                    if (is_string($value) && ! preg_match('/^[0-9]+$/', $value)) {
                        $fail($message);

                        return;
                    }

                    try {
                        Money::normalize($value);
                    } catch (InvalidArgumentException) {
                        $fail($message);
                    }
                },
            ],
            'units' => [
                'prohibited_unless:type,redemption',
                'required_if:type,redemption',
                function (string $attribute, mixed $value, Closure $fail): void {
                    $message = 'The units must be a positive number with at most 6 decimals.';

                    // Floats and booleans are never accepted: only integers and numeric strings.
                    if (is_int($value)) {
                        $value = (string) $value;
                    } elseif (! is_string($value)) {
                        $fail($message);

                        return;
                    }

                    if (! preg_match('/^[0-9]{1,18}(\.[0-9]{1,6})?$/', $value) || ! preg_match('/[1-9]/', $value)) {
                        $fail($message);
                    }
                },
            ],
        ];
    }
}