/**
 * Dollars to four decimals, always. One view earns a fraction of a cent, so a new person's first one
 * moves the figure ($0.0000 to $0.0035) where two decimals would still say $0.00, and a figure that
 * always has four keeps its width as it grows. A value that is not a number shows as a dash - never as a
 * confident $0.0000.
 */
const USD = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});

export function formatUsd(amount: string): string {
  const n = Number(amount);
  return amount.trim() !== '' && Number.isFinite(n) ? USD.format(n) : '-';
}
