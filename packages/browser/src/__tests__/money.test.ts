import { describe, expect, it } from 'vitest';
import { formatUsd } from '../lib/money';

describe('formatUsd', () => {
  it.each([
    ['0', '$0.0000'],
    // As the server sends it, to six decimals: a single view shows.
    ['0.003512', '$0.0035'],
    ['12.4', '$12.4000'],
    ['0.1284', '$0.1284'],
    ['0.12845', '$0.1285'],
    ['1234.5', '$1,234.5000'],
    ['-0.5', '-$0.5000'],
  ])('shows %s as %s', (amount, expected) => {
    expect(formatUsd(amount)).toBe(expected);
  });

  it('shows a dash, never a confident $0.0000, for a value that is not a number', () => {
    for (const amount of ['', ' ', 'abc', 'NaN', 'Infinity']) expect(formatUsd(amount)).toBe('-');
  });
});
