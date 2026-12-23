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
const resolve = (candidates, customer, extra = {}) => resolveS4PriceForMaterial({
  candidates, customer, customerPriceListType: 'ZC', dealCurrency: 'USD', ...extra,
});
const resolveOn = (candidates, customer) => resolve(candidates, customer, { customerPrice: true });

describe('resolveS4PriceForMaterial with customer prices on', () => {
  it('gives the customer its own price over the list and the general one', () => {
    expect(resolveOn([GENERAL, LIST, OWN], '500001')).toMatchObject({ price: 10, source: 'customerPrice' });
  });

  it('never gives a customer the price of another one', () => {
    expect(resolveOn([GENERAL, LIST, OWN], '500002')).toMatchObject({ price: 0.8, source: 'customerPriceList' });
    expect(resolveOn([OWN], '500002')).toBeNull();
    expect(resolveOn([OWN], null)).toBeNull();
  });

  it('takes the price that started last when two are in force', () => {
    const newer = candidate({
      conditionRecord: '0000000009', conditionRateValue: 12, customer: '500001', validityStartDate: '2026-12-01T00:00:00.000Z',
    });
    expect(resolveOn([OWN, newer], '500001').price).toBe(12);
  });

  it('also breaks ties between list and default prices by start date', () => {
    const olderDefault = candidate({ conditionRecord: '0000000005', conditionRateValue: 3, validityStartDate: '2025-01-01T00:00:00.000Z' });
    const newerDefault = candidate({ conditionRecord: '0000000006', conditionRateValue: 4, validityStartDate: '2026-06-01T00:00:00.000Z' });
    expect(resolveOn([olderDefault, newerDefault], '500001').price).toBe(4);
  });
});

describe('resolveS4PriceForMaterial with customer prices off', () => {
  const tieBreakPair = () => {
    const olderLowRecord = candidate({ conditionRecord: '0000000005', conditionRateValue: 3, validityStartDate: '2025-01-01T00:00:00.000Z' });
    const newerHighRecord = candidate({ conditionRecord: '0000000006', conditionRateValue: 4, validityStartDate: '2026-06-01T00:00:00.000Z' });
    return [newerHighRecord, olderLowRecord];
  };

  it.each([
    ['unset', {}],
    ['false', { customerPrice: false }],
    ['not a boolean true', { customerPrice: 'true' }],
  ])('ignores the owner of the condition record when the option is %s', (_label, extra) => {
    // Same result as before the option: the customer-owned price is just another default.
    expect(resolve([OWN], '500002', extra)).toMatchObject({ price: 10, source: 'productDefault' });
    expect(resolve([OWN], '500001', extra)).toMatchObject({ price: 10, source: 'productDefault' });
    expect(resolve([GENERAL, OWN], '500001', extra).source).not.toBe('customerPrice');
  });

  it('breaks ties by the lowest condition record, not by start date', () => {
    expect(resolve(tieBreakPair(), '500001').price).toBe(3);
    expect(resolve(tieBreakPair(), '500001', { customerPrice: false }).price).toBe(3);
  });

  it('gives the same answer as the option on when no condition belongs to a customer', () => {
    const plain = [GENERAL, LIST];
    expect(resolve(plain, '500001')).toEqual(resolveOn(plain, '500001'));
  });
});
