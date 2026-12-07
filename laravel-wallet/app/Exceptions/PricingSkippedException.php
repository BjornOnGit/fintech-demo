<?php

namespace App\Exceptions;

use RuntimeException;

/**
 * Thrown inside a pricing transaction to roll it back when the order turns out not to be
 * priceable any more (settled meanwhile, or its holding is too small). Always caught by FundService.
 */
class PricingSkippedException extends RuntimeException
{
}