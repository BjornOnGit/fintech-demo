<?php

namespace App\Support;

use InvalidArgumentException;

class Money
{
    /**
     * Normalize an amount to a positive integer in kobo.
     *
     * @throws InvalidArgumentException
     */
    public static function normalize(mixed $value): int
    {
        if (is_string($value)) {
            if (! preg_match('/^[1-9][0-9]*$/', $value)) {
                throw new InvalidArgumentException('Amount must be a positive integer in kobo.');
            }

            $int = filter_var($value, FILTER_VALIDATE_INT);

            if ($int === false) {
                throw new InvalidArgumentException('Amount is out of range.');
            }

            return $int;
        }

        if (is_int($value) && $value > 0) {
            return $value;
        }

        throw new InvalidArgumentException('Amount must be a positive integer in kobo.');
    }
}