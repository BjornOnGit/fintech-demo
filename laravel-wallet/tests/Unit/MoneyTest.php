<?php

namespace Tests\Unit;

use App\Support\Money;
use InvalidArgumentException;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

class MoneyTest extends TestCase
{
    public function test_accepts_positive_integers(): void
    {
        $this->assertSame(1, Money::normalize(1));
        $this->assertSame(500000, Money::normalize(500000));
    }

    public function test_accepts_positive_integer_strings(): void
    {
        $this->assertSame(1, Money::normalize('1'));
        $this->assertSame(500000, Money::normalize('500000'));
    }

    #[DataProvider('invalidValues')]
    public function test_rejects_invalid_values(mixed $value): void
    {
        $this->expectException(InvalidArgumentException::class);

        Money::normalize($value);
    }

    public static function invalidValues(): array
    {
        return [
            'float' => [10.5],
            'whole float' => [10.0],
            'zero int' => [0],
            'zero string' => ['0'],
            'negative int' => [-5],
            'negative string' => ['-5'],
            'decimal string' => ['10.5'],
            'non-numeric string' => ['abc'],
            'empty string' => [''],
            'leading space' => [' 5'],
            'overflow string' => ['99999999999999999999'],
            'null' => [null],
            'bool' => [true],
            'array' => [[5]],
        ];
    }
}