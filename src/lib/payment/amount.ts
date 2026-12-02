/** Service prices are whole rupiah stored in a PostgreSQL integer. */
export const MAX_SERVICE_PRICE = 2_147_483_647;

/** Initial online charge in whole rupiah. A zero deposit percentage means full payment. */
export function calculatePaymentAmount(price: number, dpPercentage: number): number {
  if (price <= 0) return 0;
  if (dpPercentage <= 0 || dpPercentage >= 100) return price;
  return Math.ceil((price * dpPercentage) / 100);
}
