import { describe, expect, it } from 'vitest';
import { handleMenu, type MenuDependencies } from '../src/menu';
import { formatNaira } from '../src/money';

/** Dependencies that fail the test if anything touches them: buying prompts must not call the wallet. */
const untouched = new Proxy(
  {},
  {
    get() {
      throw new Error('The buy-units prompts must not use the wallet or the session stores.');
    },
  },
) as unknown as MenuDependencies;

function ask(text: string): Promise<string> {
  return handleMenu({ sessionId: 'sess-1', text, phoneNumber: '+2348031234567' }, untouched);
}

describe('handleMenu: buy units prompts', () => {
  it('still offers the option in the main menu', async () => {
    expect(await ask('')).toBe('CON 1. Balance\n2. Transfer\n3. Buy units');
  });

  it('asks how much to invest', async () => {
    expect(await ask('3')).toBe('CON Enter amount to invest');
  });

  it('shows the confirm prompt for a valid amount', async () => {
    expect(await ask('3*1000')).toBe(
      `CON Invest ${formatNaira(100000)} in the money market fund?\n1. Yes\n2. No`,
    );
  });

  it('asks again for an invalid amount', async () => {
    expect(await ask('3*abc')).toBe('CON Invalid amount. Enter amount to invest');
  });

  it('ends politely when the customer says no', async () => {
    expect(await ask('3*1000*2')).toBe('END Purchase cancelled');
  });
});