import { jest } from '@jest/globals';
import {
  adjustListPriceForLine,
  collectListPriceRates,
} from '../../../src/domain/prices/s4-price-floor-list-price.service.js';
import { findPriceFloorViolations } from '../../../src/domain/prices/s4-price-floor-notice.service.js';

const NOW = new Date('2026-12-26T10:00:00Z');
const RATES = { DOP: { rate: 60, date: '2026-12-24' } };
const scaleRow = (line, quantity, rate) => ({
  sequentialNumber: '01',
  scaleLine: String(line),
  scaleQuantity: String(quantity),
  scaleQuantityUnit: 'KG',
  scaleAmount: '0.00',
  scaleAmountCurrency: null,
  rateValue: String(rate),
  conditionCurrency: 'USD',
});
const SCALE = {
  pricingScaleType: 'A',
  pricingScaleBasis: 'C',
  scaleQuantityUnit: 'KG',
  conditionCurrency: 'USD',
  rows: [scaleRow(7, 100, 2), scaleRow(1, 10, 3), scaleRow(4, 50, 2.5)],
};
const listPrice = (extra = {}) => ({
  price: 4, currency: 'USD', conditionQuantity: 1, conditionQuantityUnit: 'KG', conditionRecord: 'R1', ...extra,
});

describe('adjustListPriceForLine', () => {
  it('both options off: the list price is returned untouched', () => {
    const original = listPrice();

    expect(adjustListPriceForLine({ listPrice: original, quantity: 60, lineCurrency: 'DOP' }))
      .toEqual({ listPrice: original, scaleReason: null, conversion: null });
  });

  it('quantity scales: the tier of the line quantity replaces the header price', () => {
    const result = adjustListPriceForLine({
      listPrice: listPrice({ scale: SCALE }), quantity: 60, lineCurrency: 'USD', quantityScales: true,
    });

    expect(result.listPrice).toMatchObject({ price: 2.5, currency: 'USD' });
    expect(result.scaleReason).toBe('tier_applied');
  });

  it.each([
    ['below the first tier', { scale: SCALE }, 5, 'below_first_tier'],
    ['no scale in SAP', { scale: { ...SCALE, pricingScaleBasis: null, rows: [] } }, 60, 'no_scale'],
    ['a value scale', { scale: { ...SCALE, rows: [{ ...scaleRow(1, 10, 3), scaleAmount: '99' }] } }, 60, 'scale_value_based'],
    ['a unit mismatch', { scale: SCALE, conditionQuantityUnit: 'TS' }, 60, 'scale_unit_mismatch'],
    ['a failed read', { scaleReason: 'scale_read_failed' }, 60, 'scale_read_failed'],
    ['no quantity', { scale: SCALE }, null, 'below_first_tier'],
  ])('%s: keeps the header price and reports the reason', (_label, extra, quantity, reason) => {
    const result = adjustListPriceForLine({
      listPrice: listPrice(extra), quantity, lineCurrency: 'USD', quantityScales: true,
    });

    expect(result.listPrice.price).toBe(4);
    expect(result.scaleReason).toBe(reason);
  });

  it('keeps the per-N-units meaning of the tier rate', () => {
    const result = adjustListPriceForLine({
      listPrice: listPrice({ price: 3, conditionQuantity: 1000, scale: { ...SCALE, rows: [scaleRow(1, 10, 3000), scaleRow(2, 50, 2500)] } }),
      quantity: 60,
      lineCurrency: 'USD',
      quantityScales: true,
    });

    expect(result.listPrice.price).toBe(2.5);
  });

  it('conversion: USD list price in a DOP line', () => {
    const result = adjustListPriceForLine({
      listPrice: listPrice(), quantity: 1, lineCurrency: 'DOP', conversion: { rates: RATES, now: NOW, maxAgeDays: null },
    });

    expect(result.listPrice).toMatchObject({ price: 240, currency: 'DOP' });
    expect(result.conversion).toMatchObject({ fromCurrency: 'USD', toCurrency: 'DOP', multiplier: 60 });
  });

  it('tier first, conversion second', () => {
    const result = adjustListPriceForLine({
      listPrice: listPrice({ scale: SCALE }),
      quantity: 60,
      lineCurrency: 'DOP',
      quantityScales: true,
      conversion: { rates: RATES, now: NOW, maxAgeDays: null },
    });

    // 2.5 USD (tier) x 60, not 4 USD (header) x 60.
    expect(result.listPrice).toMatchObject({ price: 150, currency: 'DOP' });
  });

  it.each([
    ['no rate', {}, null],
    ['invalid rate', { DOP: { rate: 0, date: '2026-12-24' } }, null],
    ['stale rate', { DOP: { rate: 60, date: '2026-12-01' } }, 3],
  ])('conversion with %s: the line is not compared (null list price)', (_label, rates, maxAgeDays) => {
    const result = adjustListPriceForLine({
      listPrice: listPrice(), quantity: 1, lineCurrency: 'DOP', conversion: { rates, now: NOW, maxAgeDays },
    });

    expect(result.listPrice).toBeNull();
  });

  it('a list price already in the line currency is not converted and needs no rate', () => {
    const result = adjustListPriceForLine({
      listPrice: listPrice({ currency: 'DOP', price: 99 }),
      quantity: 1,
      lineCurrency: 'DOP',
      conversion: { rates: {}, now: NOW, maxAgeDays: null },
    });

    expect(result.listPrice.price).toBe(99);
  });
});

describe('collectListPriceRates', () => {
  it('reads each needed currency once and parses the SAP rows', async () => {
    const readRate = jest.fn(async ({ sourceCurrency }) => ({
      AbsoluteExchangeRate: sourceCurrency === 'DOP' ? '60' : '7.7', ExchangeRateEffectiveDate: '2026-12-24T00:00:00',
    }));

    const rates = await collectListPriceRates({
      pairs: [['USD', 'DOP'], ['USD', 'DOP'], ['GTQ', 'DOP'], ['USD', 'USD']],
      readRate,
      pivotCurrency: 'USD',
    });

    expect(readRate).toHaveBeenCalledTimes(2);
    expect(readRate).toHaveBeenCalledWith({ sourceCurrency: 'DOP', targetCurrency: 'USD' });
    expect(rates).toEqual({ DOP: { rate: 60, date: '2026-12-24' }, GTQ: { rate: 7.7, date: '2026-12-24' } });
  });

  it('a failed or empty read is a null entry and never throws', async () => {
    const onError = jest.fn();
    const readRate = jest.fn(async ({ sourceCurrency }) => {
      if (sourceCurrency === 'DOP') throw new Error('boom');
      return null;
    });

    const rates = await collectListPriceRates({
      pairs: [['USD', 'DOP'], ['USD', 'GTQ']], readRate, pivotCurrency: 'USD', onError,
    });

    expect(rates).toEqual({ DOP: null, GTQ: null });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ currency: 'DOP' }));
  });
});

describe('findPriceFloorViolations with adjustListPrice', () => {
  const items = [{
    Material: 'A01',
    RequestedQuantity: '60',
    to_PricingElement: [{ ConditionRateValue: '120', ConditionCurrency: 'DOP' }],
  }];

  it('compares against the adjusted list price (tier 2.5 USD = 150 DOP, minimum 135 with 10%)', () => {
    const adjust = ({ listPrice: entry, item, lineCurrency }) => adjustListPriceForLine({
      listPrice: entry,
      quantity: Number(item.RequestedQuantity),
      lineCurrency,
      quantityScales: true,
      conversion: { rates: RATES, now: NOW, maxAgeDays: null },
    }).listPrice;

    const violations = findPriceFloorViolations({
      items, lineItems: [{ name: 'A' }], listPrices: { A01: listPrice({ scale: SCALE }) }, maxDiscountPercent: 10, adjustListPrice: adjust,
    });

    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({ currency: 'DOP', priceScaled: 1200000, minimumScaled: 1350000 });
  });

  it('a hook that returns null skips the line', () => {
    const violations = findPriceFloorViolations({
      items, lineItems: [], listPrices: { A01: listPrice() }, maxDiscountPercent: 10, adjustListPrice: () => null,
    });

    expect(violations).toEqual([]);
  });

  it('without the hook a list price in another currency is skipped, as before', () => {
    expect(findPriceFloorViolations({
      items, lineItems: [], listPrices: { A01: listPrice() }, maxDiscountPercent: 10,
    })).toEqual([]);
  });
});
