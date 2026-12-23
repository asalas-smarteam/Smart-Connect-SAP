import { resolveS4PriceForMaterial } from '../../../src/domain/prices/s4-price-resolution.service.js';

const candidate = (overrides) => ({
  conditionRecord: '0000000001',
  conditionTable: '504',
  priceListType: null,
  customer: null,
  validityStartDate: '2026-01-01T00:00:00.000Z',
  conditionRateValue: 1,
  conditionCurrency: 'USD',
  conditionQuantity: 1,
  ...overrides,
});
const GENERAL = candidate({ conditionRecord: '0000000002', conditionRateValue: 0.65 });
const OWN = candidate({ conditionRecord: '0000000003', conditionRateValue: 10, customer: '0000500001' });
const LIST = candidate({
  conditionRecord: '0000000004', conditionTable: '502', priceListType: 'ZC', conditionRateValue: 0.8,
});
const resolve = (candidates, customer) => resolveS4PriceForMaterial({
  candidates, customer, customerPriceListType: 'ZC', dealCurrency: 'USD',
});

describe('resolveS4PriceForMaterial with customer prices', () => {
  it('gives the customer its own price over the list and the general one', () => {
    expect(resolve([GENERAL, LIST, OWN], '500001')).toMatchObject({ price: 10, source: 'customerPrice' });
  });

  it('never gives a customer the price of another one', () => {
    expect(resolve([GENERAL, LIST, OWN], '500002')).toMatchObject({ price: 0.8, source: 'customerPriceList' });
    expect(resolve([OWN], '500002')).toBeNull();
    expect(resolve([OWN], null)).toBeNull();
  });

  it('takes the price that started last when two are in force', () => {
    const newer = candidate({
      conditionRecord: '0000000009', conditionRateValue: 12, customer: '500001', validityStartDate: '2026-12-01T00:00:00.000Z',
    });
    expect(resolve([OWN, newer], '500001').price).toBe(12);
  });
});
