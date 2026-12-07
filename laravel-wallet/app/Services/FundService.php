<?php

namespace App\Services;

use App\Exceptions\FundInactiveException;
use App\Exceptions\FundNotFoundException;
use App\Exceptions\InsufficientFundsException;
use App\Exceptions\InsufficientUnitsException;
use App\Exceptions\PricingSkippedException;
use App\Models\Account;
use App\Models\Fund;
use App\Models\FundHolding;
use App\Models\FundNav;
use App\Models\FundOrder;
use App\Models\FundUnitEntry;
use App\Models\Transfer;
use App\Support\Money;
use Carbon\CarbonInterface;
use Database\Seeders\SystemAccountsSeeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use InvalidArgumentException;
use RuntimeException;

class FundService
{
    public function __construct(private TransferService $transfers)
    {
    }

    /**
     * The date an order placed at $now will be priced for: today if it arrives
     * before the fund's cutoff time, tomorrow if it arrives at or after it.
     * Weekends and holidays are out of scope.
     *
     * The cutoff is compared in the timezone of $now.
     */
    public function orderDateFor(Fund $fund, CarbonInterface $now): CarbonInterface
    {
        $cutoff = $now->copy()->setTimeFromTimeString($fund->cutoff_time);

        $date = $now->copy()->startOfDay();

        return $now->greaterThanOrEqualTo($cutoff) ? $date->addDay() : $date;
    }

    /**
     * Move $amount kobo from the user's account into FUND_POOL and create a pending
     * subscription order, in one transaction. The transfer and the order share $reference.
     * The accounts are locked first (in ascending id order) by TransferService.
     * Every rejection below happens before anything is written.
     *
     * @throws \InvalidArgumentException when the amount is not a positive integer
     * @throws FundNotFoundException when no fund has this code
     * @throws FundInactiveException when the fund is not active
     * @throws \App\Exceptions\InsufficientFundsException when the account cannot cover the amount
     * @throws RuntimeException when the FUND_POOL account has not been seeded
     */
    public function subscribe(Account $account, string $fundCode, int $amount, string $reference): FundOrder
    {
        $amount = Money::normalize($amount);

        $fund = Fund::where('code', $fundCode)->first();

        if ($fund === null) {
            throw new FundNotFoundException('This fund does not exist.');
        }

        if ($fund->status !== Fund::STATUS_ACTIVE) {
            throw new FundInactiveException('This fund is not accepting orders.');
        }

        $pool = $this->poolAccount();

        $orderDate = $this->orderDateFor($fund, now())->toDateString();
        $order = null;

        $this->transfers->createTransfer(
            Transfer::TYPE_FUND_SUBSCRIPTION,
            $reference,
            $account->id,
            $pool->id,
            $amount,
            function (Transfer $transfer) use ($reference, $account, $fund, $amount, $orderDate, &$order) {
                $order = FundOrder::create([
                    'reference' => $reference,
                    'account_id' => $account->id,
                    'fund_id' => $fund->id,
                    'type' => FundOrder::TYPE_SUBSCRIPTION,
                    'amount_minor' => $amount,
                    'status' => FundOrder::STATUS_PENDING,
                    'order_date' => $orderDate,
                ]);
            }
        );

        return $order;
    }

    /**
     * Create a pending redemption order for $units (a decimal string, positive, at most
     * 6 decimals) if the account's available units cover it. Available units are the holding
     * minus the units of the account's other pending redemptions of this fund. No units or
     * money move here: that happens when the order is priced.
     *
     * The account row and then the holding row are locked before the check, so two simultaneous
     * redemptions cannot both pass it, and pricing (which locks the account first) cannot
     * deadlock with it. Redemptions are allowed from an inactive fund.
     *
     * @throws InvalidArgumentException when $units is not a positive decimal with at most 6 decimals
     * @throws FundNotFoundException when no fund has this code
     * @throws InsufficientUnitsException when the available units do not cover $units
     */
    public function redeem(Account $account, string $fundCode, string $units, string $reference): FundOrder
    {
        if (! preg_match('/^[0-9]{1,18}(\.[0-9]{1,6})?$/', $units) || bccomp($units, '0', 6) <= 0) {
            throw new InvalidArgumentException('Units must be a positive decimal with at most 6 decimals.');
        }

        $fund = Fund::where('code', $fundCode)->first();

        if ($fund === null) {
            throw new FundNotFoundException('This fund does not exist.');
        }

        $orderDate = $this->orderDateFor($fund, now())->toDateString();

        return DB::transaction(function () use ($account, $fund, $units, $reference, $orderDate) {
            // Lock order: account first, then holding. Pricing takes them in the same order.
            Account::where('id', $account->id)->lockForUpdate()->first();

            $holding = FundHolding::where('account_id', $account->id)
                ->where('fund_id', $fund->id)
                ->lockForUpdate()
                ->first();

            $reserved = '0';

            $pending = FundOrder::where('account_id', $account->id)
                ->where('fund_id', $fund->id)
                ->where('type', FundOrder::TYPE_REDEMPTION)
                ->where('status', FundOrder::STATUS_PENDING)
                ->get();

            foreach ($pending as $other) {
                $reserved = bcadd($reserved, $other->units ?? '0', 6);
            }

            $available = bcsub($holding?->units ?? '0', $reserved, 6);

            if (bccomp($units, $available, 6) > 0) {
                throw new InsufficientUnitsException('Insufficient units.');
            }

            return FundOrder::create([
                'reference' => $reference,
                'account_id' => $account->id,
                'fund_id' => $fund->id,
                'type' => FundOrder::TYPE_REDEMPTION,
                'units' => $units,
                'status' => FundOrder::STATUS_PENDING,
                'order_date' => $orderDate,
            ]);
        });
    }

    /**
     * Price every pending subscription and redemption of $fund whose order_date is on or before
     * $navDate ('Y-m-d'), using the NAV published for $navDate. Each order is priced on its own
     * (see priceOrder), so running this again is safe: settled orders are skipped, and an order
     * that cannot be priced yet stays pending for the next run.
     * Orders are walked in a fixed order (date, then redemptions before subscriptions, then id),
     * so concurrent runs lock rows in the same sequence.
     * Returns how many orders were priced by this call.
     *
     * @throws RuntimeException when no NAV was published for $fund on $navDate
     */
    public function priceOrders(Fund $fund, string $navDate): int
    {
        $nav = FundNav::where('fund_id', $fund->id)->where('nav_date', $navDate)->first();

        if ($nav === null) {
            throw new RuntimeException("No NAV has been published for {$fund->code} on {$navDate}.");
        }

        $orders = FundOrder::where('fund_id', $fund->id)
            ->whereIn('type', [FundOrder::TYPE_SUBSCRIPTION, FundOrder::TYPE_REDEMPTION])
            ->where('status', FundOrder::STATUS_PENDING)
            ->where('order_date', '<=', $navDate)
            ->orderBy('order_date')
            ->orderBy('type')
            ->orderBy('id')
            ->get();

        $priced = 0;

        foreach ($orders as $order) {
            if ($this->priceOrder($order, $nav)) {
                $priced++;
            }
        }

        return $priced;
    }

    /**
     * Price one order against $nav. Returns true if it was priced, false if it was skipped
     * (already settled, not due yet, another fund's, or not payable right now).
     */
    public function priceOrder(FundOrder $order, FundNav $nav): bool
    {
        return $order->type === FundOrder::TYPE_REDEMPTION
            ? $this->priceRedemption($order, $nav)
            : $this->priceSubscription($order, $nav);
    }

    /**
     * Price one subscription in its own transaction:
     * units = amount_minor / nav_per_unit (bcmath, scale 6, truncated, never floats), one unit
     * entry, the holding increased, the order settled.
     *
     * The order row is re-read with a row lock first, and nothing is written unless it is still
     * a pending subscription of the NAV's fund dated on or before the NAV date. So a copy that
     * went stale because another run settled the order meanwhile is skipped.
     */
    private function priceSubscription(FundOrder $order, FundNav $nav): bool
    {
        return DB::transaction(function () use ($order, $nav) {
            $locked = FundOrder::where('id', $order->id)->lockForUpdate()->first();

            if ($locked === null || ! $this->matches($locked, $nav, FundOrder::TYPE_SUBSCRIPTION)) {
                return false;
            }

            $units = bcdiv((string) $locked->amount_minor, $nav->nav_per_unit, 6);

            FundUnitEntry::create([
                'order_id' => $locked->id,
                'account_id' => $locked->account_id,
                'fund_id' => $locked->fund_id,
                'units_delta' => $units,
            ]);

            $this->addToHolding($locked->account_id, $locked->fund_id, $units);

            $locked->update([
                'units' => $units,
                'status' => FundOrder::STATUS_SETTLED,
            ]);

            return true;
        });
    }

    /**
     * Price one redemption: the user is paid floor(units x nav) kobo from FUND_POOL (a
     * fund_redemption transfer, reference "redemption-{order id}"), a negative unit entry is
     * written, the holding is reduced and the order is settled, all in ONE transaction.
     *
     * The transfer is created by TransferService, which locks the accounts first. The order row
     * is then re-read with a row lock inside that transaction, so a stale copy is skipped and
     * the transaction rolls back. The order simply stays pending when:
     *  - it is no longer due or pending, or the holding is smaller than its units (nothing is written);
     *  - FUND_POOL cannot cover the payout (the transfer rolls back; the next run tries again).
     * A payout that floors to 0 kobo marks the order failed and keeps the units.
     *
     * @throws RuntimeException when the FUND_POOL account has not been seeded
     */
    private function priceRedemption(FundOrder $order, FundNav $nav): bool
    {
        $current = FundOrder::find($order->id);

        if ($current === null || ! $this->matches($current, $nav, FundOrder::TYPE_REDEMPTION)) {
            return false;
        }

        $holding = FundHolding::where('account_id', $current->account_id)
            ->where('fund_id', $current->fund_id)
            ->first();

        if ($holding === null || bccomp($holding->units, $current->units, 6) < 0) {
            return false;
        }

        $kobo = (int) bcmul($current->units, $nav->nav_per_unit, 0);

        if ($kobo === 0) {
            FundOrder::where('id', $current->id)
                ->where('status', FundOrder::STATUS_PENDING)
                ->update(['status' => FundOrder::STATUS_FAILED]);

            return false;
        }

        $pool = $this->poolAccount();

        try {
            $this->transfers->createTransfer(
                Transfer::TYPE_FUND_REDEMPTION,
                'redemption-' . $current->id,
                $pool->id,
                $current->account_id,
                $kobo,
                function (Transfer $transfer) use ($current, $nav) {
                    $locked = FundOrder::where('id', $current->id)->lockForUpdate()->first();

                    if ($locked === null || ! $this->matches($locked, $nav, FundOrder::TYPE_REDEMPTION)) {
                        throw new PricingSkippedException('The order is no longer pending.');
                    }

                    // Reduce the holding, never below zero.
                    $reduced = DB::update(
                        'UPDATE fund_holdings SET units = units - ?, updated_at = ?
                         WHERE account_id = ? AND fund_id = ? AND units >= ?',
                        [$locked->units, now(), $locked->account_id, $locked->fund_id, $locked->units]
                    );

                    if ($reduced === 0) {
                        throw new PricingSkippedException('The holding is smaller than the order.');
                    }

                    FundUnitEntry::create([
                        'order_id' => $locked->id,
                        'account_id' => $locked->account_id,
                        'fund_id' => $locked->fund_id,
                        'units_delta' => bcmul($locked->units, '-1', 6),
                    ]);

                    $locked->update(['status' => FundOrder::STATUS_SETTLED]);
                }
            );
        } catch (InsufficientFundsException|PricingSkippedException) {
            return false;
        }

        return true;
    }

    /**
     * A pending order of $type, of the NAV's fund, dated on or before the NAV date.
     */
    private function matches(FundOrder $order, FundNav $nav, string $type): bool
    {
        return $order->status === FundOrder::STATUS_PENDING
            && $order->type === $type
            && $order->fund_id === $nav->fund_id
            && $order->order_date->toDateString() <= $nav->nav_date->toDateString();
    }

    /**
     * @throws RuntimeException when the FUND_POOL account has not been seeded
     */
    private function poolAccount(): Account
    {
        $pool = Account::where('owner_ref', SystemAccountsSeeder::FUND_POOL)
            ->where('is_system', true)
            ->first();

        if ($pool === null) {
            throw new RuntimeException(
                'The FUND_POOL system account is missing. Run: php artisan db:seed --class=SystemAccountsSeeder'
            );
        }

        return $pool;
    }

    /**
     * Add $units to the holding of $accountId in $fundId in one atomic statement, creating the
     * row if needed. The unique (account_id, fund_id) index makes concurrent calls add up
     * instead of overwriting each other.
     */
    private function addToHolding(string $accountId, string $fundId, string $units): void
    {
        $now = now();

        DB::statement(
            'INSERT INTO fund_holdings (id, account_id, fund_id, units, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (account_id, fund_id)
             DO UPDATE SET units = fund_holdings.units + EXCLUDED.units, updated_at = EXCLUDED.updated_at',
            [(string) Str::uuid(), $accountId, $fundId, $units, $now, $now]
        );
    }
}