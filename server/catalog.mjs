// The one server-owned catalogue, in integer cents. Clients never send prices.
export const CATALOG = Object.freeze([
  { sku: 'day_pass', kind: 'pass', name: 'Day Pass', amountCents: 199, currency: 'usd', durationHours: 24, priceEnv: 'STRIPE_PRICE_DAY_PASS' },
  { sku: 'unlimited', kind: 'unlimited', name: 'Unlimited', amountCents: 2499, currency: 'usd', priceEnv: 'STRIPE_PRICE_UNLIMITED' },
  { sku: 'car_roadster', kind: 'car', name: 'Vintage Roadster', amountCents: 199, currency: 'usd', carId: 'roadster', priceEnv: 'STRIPE_PRICE_CAR_ROADSTER' },
  { sku: 'car_hatch', kind: 'car', name: 'Rally Hatch', amountCents: 299, currency: 'usd', carId: 'hatch', priceEnv: 'STRIPE_PRICE_CAR_HATCH' },
  { sku: 'car_gt', kind: 'car', name: 'Mid-Engine GT', amountCents: 399, currency: 'usd', carId: 'gt', priceEnv: 'STRIPE_PRICE_CAR_GT' },
]);
export const FREE_DAILY_SECONDS = 300;
export const item = (sku) => CATALOG.find((i) => i.sku === sku) ?? null;
export function publicCatalog(cfg) {
  return {
    items: CATALOG.map(({ priceEnv, ...rest }) => rest),
    freeDailySeconds: FREE_DAILY_SECONDS,
    checkoutEnabled: cfg.checkoutEnabled,
    checkoutReason: cfg.checkoutReason,
  };
}
