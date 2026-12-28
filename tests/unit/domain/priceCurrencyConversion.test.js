import {
  convertPriceViaPivot,
  formatAmount,
  formatMultiplier,
  isRateWithinMaxAge,
  listRequiredRateCurrencies,
} from '../../../src/domain/currency/price-currency-conversion.service.js';
import { parseExchangeRate } from '../../../src/domain/currency/exchange-rate.service.js';

const NOW = new Date('2026-12-26T10:00:00.000Z');
// SAP rates are units of the currency per 1 USD.
const RATES = {
  DOP: { rate: 60.25, date: '2026-12-24' },
  GTQ: { rate: 7.7, date: '2026-12-22' },
};

describe('parseExchangeRate', () => {
  it('reads the rate and the effective date (OData and ISO)', () => {
    expect(parseExchangeRate({ AbsoluteExchangeRate: '60.25000', ExchangeRateEffectiveDate: '/Date(1782259200000)/' }))
      .toEqual({ rate: 60.25, date: '2026-06-24' });
    expect(parseExchangeRate({ AbsoluteExchangeRate: 7.7, ExchangeRateEffectiveDate: '2026-12-22T00:00:00' }))
      .toEqual({ rate: 7.7, date: '2026-12-22' });
  });

  it.each([null, undefined, {}, { AbsoluteExchangeRate: '0' }, { AbsoluteExchangeRate: 0 },
    { AbsoluteExchangeRate: '-3' }, { AbsoluteExchangeRate: 'abc' }, { AbsoluteExchangeRate: NaN },
    { AbsoluteExchangeRate: Infinity }, { AbsoluteExchangeRate: '' }, { AbsoluteExchangeRate: true }])(
    'is null for an unusable rate: %j',
    (row) => expect(parseExchangeRate(row)).toBeNull()
  );
});

describe('listRequiredRateCurrencies', () => {
  it('needs only the non USD side when one side is USD, both otherwise, none for the same currency', () => {
    expect(listRequiredRateCurrencies('USD', 'DOP')).toEqual(['DOP']);
    expect(listRequiredRateCurrencies('dop', 'usd')).toEqual(['DOP']);
    expect(listRequiredRateCurrencies('DOP', 'GTQ')).toEqual(['DOP', 'GTQ']);
    expect(listRequiredRateCurrencies('DOP', 'DOP')).toEqual([]);
    expect(listRequiredRateCurrencies(null, 'DOP')).toEqual([]);
  });
});

describe('isRateWithinMaxAge', () => {
  it('has no limit when maxAgeDays is not set', () => {
    expect(isRateWithinMaxAge('2020-01-01', { now: NOW })).toBe(true);
    expect(isRateWithinMaxAge(null, { now: NOW, maxAgeDays: null })).toBe(true);
  });

  it('counts calendar days: the limit day passes, the next one does not', () => {
    expect(isRateWithinMaxAge('2026-12-19', { now: NOW, maxAgeDays: 7 })).toBe(true);
    expect(isRateWithinMaxAge('2026-12-18', { now: NOW, maxAgeDays: 7 })).toBe(false);
    expect(isRateWithinMaxAge('2026-12-26', { now: NOW, maxAgeDays: 0 })).toBe(true);
    expect(isRateWithinMaxAge('2026-12-25', { now: NOW, maxAgeDays: 0 })).toBe(false);
  });

  it('a limit with a rate that has no date cannot be proven recent', () => {
    expect(isRateWithinMaxAge(null, { now: NOW, maxAgeDays: 30 })).toBe(false);
    expect(isRateWithinMaxAge('not a date', { now: NOW, maxAgeDays: 30 })).toBe(false);
  });
});

describe('convertPriceViaPivot', () => {
  const convert = (overrides) => convertPriceViaPivot({
    amount: 100, fromCurrency: 'USD', toCurrency: 'DOP', rates: RATES, now: NOW, ...overrides,
  });

  it('USD to X multiplies by the rate', () => {
    expect(convert()).toMatchObject({
      fromCurrency: 'USD', toCurrency: 'DOP', multiplier: 60.25, rateDate: '2026-12-24',
    });
    expect(convert().price).toBeCloseTo(6025, 6);
  });

  it('X to USD divides by the rate (the verified direction: 103,546.01 DOP = 1,718.61 USD)', () => {
    const result = convert({ amount: 103546.01, fromCurrency: 'DOP', toCurrency: 'USD' });

    expect(Math.round(result.price * 100) / 100).toBe(1718.61);
    expect(result.multiplier).toBeCloseTo(1 / 60.25, 10);
  });

  it('X to Y goes through USD and reports the OLDEST rate date', () => {
    const result = convert({ amount: 602.5, fromCurrency: 'DOP', toCurrency: 'GTQ' });

    expect(result.price).toBeCloseTo((602.5 / 60.25) * 7.7, 8);
    expect(result.multiplier).toBeCloseTo(7.7 / 60.25, 10);
    expect(result.rateDate).toBe('2026-12-22');
  });

  it('is case insensitive on the currencies', () => {
    expect(convert({ fromCurrency: 'usd', toCurrency: 'dop' }).price).toBeCloseTo(6025, 6);
  });

  it('has no date when one of the rates has none', () => {
    const rates = { ...RATES, GTQ: { rate: 7.7, date: null } };

    expect(convert({ fromCurrency: 'DOP', toCurrency: 'GTQ', rates }).rateDate).toBeNull();
  });

  it('is null for the same currency and for unusable amounts', () => {
    expect(convert({ fromCurrency: 'DOP', toCurrency: 'DOP' })).toBeNull();

    for (const amount of [0, -5, NaN, Infinity, '100', null, undefined]) {
      expect(convert({ amount })).toBeNull();
    }
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['zero', { rate: 0, date: '2026-12-24' }],
    ['negative', { rate: -60, date: '2026-12-24' }],
    ['NaN', { rate: NaN, date: '2026-12-24' }],
    ['infinite', { rate: Infinity, date: '2026-12-24' }],
    ['a string', { rate: '60.25', date: '2026-12-24' }],
  ])('is null when the rate is %s', (_label, entry) => {
    expect(convert({ rates: { DOP: entry } })).toBeNull();
  });

  it('is null when either rate of a cross conversion is bad', () => {
    expect(convert({ fromCurrency: 'DOP', toCurrency: 'GTQ', rates: { DOP: RATES.DOP } })).toBeNull();
    expect(convert({ fromCurrency: 'DOP', toCurrency: 'GTQ', rates: { GTQ: RATES.GTQ } })).toBeNull();
  });

  it('is null when a rate is older than maxAgeDays, and converts at the limit', () => {
    expect(convert({ maxAgeDays: 1 })).toBeNull();
    expect(convert({ maxAgeDays: 2 }).price).toBeCloseTo(6025, 6);
    // Cross: the older rate (GTQ, 4 days) decides.
    expect(convert({ fromCurrency: 'DOP', toCurrency: 'GTQ', maxAgeDays: 3 })).toBeNull();
    expect(convert({ fromCurrency: 'DOP', toCurrency: 'GTQ', maxAgeDays: 4 })).not.toBeNull();
  });
});

describe('formatting', () => {
  it('formats amounts with two decimals and a thousands separator', () => {
    expect(formatAmount(1234.5)).toBe('1,234.50');
    expect(formatAmount(602.5)).toBe('602.50');
  });

  it('formats the multiplier without grouping or trailing zeros', () => {
    expect(formatMultiplier(60.25)).toBe('60.25');
    expect(formatMultiplier(1 / 60.25)).toBe('0.01659751');
    expect(formatMultiplier(1000)).toBe('1000');
  });
});
