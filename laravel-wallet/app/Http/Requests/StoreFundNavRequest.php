<?php

namespace App\Http\Requests;

use Closure;
use Illuminate\Foundation\Http\FormRequest;

class StoreFundNavRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /**
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return [
            'nav_date' => ['required', 'string', 'date_format:Y-m-d'],
            'nav_per_unit' => [
                'required',
                function (string $attribute, mixed $value, Closure $fail): void {
                    $message = 'The nav per unit must be a positive number with at most 6 decimals.';

                    // Floats and booleans are never accepted: only integers and numeric strings.
                    if (is_int($value)) {
                        $value = (string) $value;
                    } elseif (! is_string($value)) {
                        $fail($message);

                        return;
                    }

                    // Up to 12 integer digits and 6 decimals, which is what decimal(18,6) can hold.
                    if (! preg_match('/^[0-9]{1,12}(\.[0-9]{1,6})?$/', $value) || ! preg_match('/[1-9]/', $value)) {
                        $fail($message);
                    }
                },
            ],
        ];
    }
}