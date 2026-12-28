import {
  SCALE_REASONS,
  applyQuantityScale,
  evaluateQuantityScale,
  pickScaleTier,
} from '../../../src/domain/prices/s4-price-scale.service.js';

function row(overrides = {}) {
  return {
    sequentialNumber: '01',
    scaleLine: '1',
    scaleQuantity: '31.000',
    scaleQuantityUnit: 'KG',
    scaleAmount: '0.00',
    scaleAmountCurrency: null,
    rateValue: '2.6100',
    conditionCurrency: 'USD',
    ...overrides,
  };
}

function scale(overrides = {}) {
  return {
    pricingScaleType: 'A',
    pricingScaleBasis: 'C',
    scaleQuantityUnit: 'KG',
    conditionCurrency: 'USD',
    rows: [row()],
    ...overrides,
  };
}

const evaluate = (value, extra = {}) => evaluateQuantityScale({
  scale: value, recordUnit: 'KG', recordCurrency: 'USD', ...extra,
});

describe('evaluateQuantityScale: accepted shapes', () => {
  it('accepts one tier', () => {
    expect(evaluate(scale())).toEqual({ tiers: [{ quantity: 31, rate: 2.61, line: '1' }], unit: 'KG' });
  });

  it('sorts by quantity, not by (non contiguous) line number', () => {
    const result = evaluate(scale({
      rows: [
        row({ scaleLine: '7', scaleQuantity: '100', rateValue: '2.0' }),
        row({ scaleLine: '1', scaleQuantity: '10', rateValue: '3.0' }),
        row({ scaleLine: '4', scaleQuantity: '50', rateValue: '2.5' }),
      ],
    }));

    expect(result.tiers.map((tier) => [tier.line, tier.quantity, tier.rate])).toEqual([
      ['1', 10, 3], ['4', 50, 2.5], ['7', 100, 2],
    ]);
  });

  it('accepts a row without currency (it inherits the record one)', () => {
    expect(evaluate(scale({ rows: [row({ conditionCurrency: null })] })).tiers).toHaveLength(1);
  });
});

describe('evaluateQuantityScale: fallbacks', () => {
  it.each([
    ['no header', null, SCALE_REASONS.HEADER_MISSING],
    ['no scale (basis empty, no rows)', scale({ pricingScaleBasis: null, rows: [] }), SCALE_REASONS.NO_SCALE],
    ['basis C but no rows', scale({ rows: [] }), SCALE_REASONS.NO_SCALE],
    ['to-scale type B', scale({ pricingScaleType: 'B' }), SCALE_REASONS.TYPE_UNSUPPORTED],
    ['empty type with rows', scale({ pricingScaleType: null }), SCALE_REASONS.TYPE_UNSUPPORTED],
    ['other basis', scale({ pricingScaleBasis: 'B' }), SCALE_REASONS.BASIS_UNSUPPORTED],
    ['value scale (amount)', scale({ rows: [row({ scaleAmount: '1000.00' })] }), SCALE_REASONS.VALUE_SCALE],
    ['value scale (amount currency)', scale({ rows: [row({ scaleAmountCurrency: 'USD' })] }), SCALE_REASONS.VALUE_SCALE],
    ['header unit differs from the record unit', scale({ scaleQuantityUnit: 'TS', rows: [row({ scaleQuantityUnit: 'TS' })] }), SCALE_REASONS.UNIT_MISMATCH],
    ['row unit differs from the header', scale({ rows: [row(), row({ scaleLine: '2', scaleQuantity: '60', scaleQuantityUnit: 'TS' })] }), SCALE_REASONS.UNIT_MISMATCH],
    ['no unit at all', scale({ scaleQuantityUnit: null, rows: [row({ scaleQuantityUnit: null })] }), SCALE_REASONS.UNIT_MISMATCH],
    ['row currency differs from the record', scale({ rows: [row({ conditionCurrency: 'DOP' })] }), SCALE_REASONS.CURRENCY_MISMATCH],
    ['header currency differs from the record', scale({ conditionCurrency: 'DOP' }), SCALE_REASONS.CURRENCY_MISMATCH],
    ['zero threshold', scale({ rows: [row({ scaleQuantity: '0' })] }), SCALE_REASONS.INVALID_ROW],
    ['negative threshold', scale({ rows: [row({ scaleQuantity: '-5' })] }), SCALE_REASONS.INVALID_ROW],
    ['text threshold', scale({ rows: [row({ scaleQuantity: 'abc' })] }), SCALE_REASONS.INVALID_ROW],
    ['zero rate', scale({ rows: [row({ rateValue: '0' })] }), SCALE_REASONS.INVALID_ROW],
    ['negative rate', scale({ rows: [row({ rateValue: '-1' })] }), SCALE_REASONS.INVALID_ROW],
    ['non numeric rate', scale({ rows: [row({ rateValue: 'x' })] }), SCALE_REASONS.INVALID_ROW],
    ['two condition sequences', scale({ rows: [row(), row({ sequentialNumber: '02', scaleLine: '2', scaleQuantity: '60' })] }), SCALE_REASONS.INVALID_ROW],
    ['duplicate thresholds', scale({ rows: [row(), row({ scaleLine: '2' })] }), SCALE_REASONS.NOT_INCREASING],
  ])('%s', (_label, value, reason) => {
    expect(evaluate(value)).toEqual({ tiers: null, reason });
  });

  it('a record without unit cannot be matched with the scale unit', () => {
    expect(evaluate(scale(), { recordUnit: null }).reason).toBe(SCALE_REASONS.UNIT_MISMATCH);
  });
});

describe('pickScaleTier ("from" scale)', () => {
  const tiers = [
    { quantity: 10, rate: 3 }, { quantity: 50, rate: 2.5 }, { quantity: 100, rate: 2 },
  ];

  it.each([
    [9.999, null], [10, 3], [10.001, 3], [49, 3], [50, 2.5], [99.9, 2.5], [100, 2], [100000, 2],
  ])('quantity %s -> %j', (quantity, rate) => {
    expect(pickScaleTier({ tiers, quantity })?.rate ?? null).toBe(rate);
  });

  it.each([null, undefined, 'abc', NaN])('an unusable quantity (%s) picks nothing', (quantity) => {
    expect(pickScaleTier({ tiers, quantity })).toBeNull();
  });
});

describe('applyQuantityScale', () => {
  const resolved = { price: 9, currency: 'USD', conditionRecord: 'R1', conditionQuantityUnit: 'KG' };
  const candidate = {
    conditionRecord: 'R1', conditionQuantity: 1, conditionQuantityUnit: 'KG', conditionCurrency: 'USD',
  };

  it('replaces the price with the tier rate, keeping the rest of the resolution', () => {
    const result = applyQuantityScale({ resolved, candidate, scale: scale(), quantity: 31 });

    expect(result.reason).toBe(SCALE_REASONS.APPLIED);
    expect(result.resolved).toEqual({ ...resolved, price: 2.61 });
    expect(result.tier).toMatchObject({ thresholdQuantity: 31, unit: 'KG', rate: 2.61, unitPrice: 2.61 });
  });

  it('keeps the per-N-units meaning: rate / ConditionQuantity', () => {
    const result = applyQuantityScale({
      resolved,
      candidate: { ...candidate, conditionQuantity: 1000 },
      scale: scale({ rows: [row({ rateValue: '2610' })] }),
      quantity: 31,
    });

    expect(result.resolved.price).toBe(2.61);
  });

  it('below the first tier keeps the record price', () => {
    const result = applyQuantityScale({ resolved, candidate, scale: scale(), quantity: 30 });

    expect(result).toEqual({ resolved, reason: SCALE_REASONS.BELOW_FIRST_TIER, tier: null });
  });

  it('any invalid scale keeps the record price', () => {
    const result = applyQuantityScale({
      resolved, candidate, scale: scale({ pricingScaleType: 'B' }), quantity: 31,
    });

    expect(result).toEqual({ resolved, reason: SCALE_REASONS.TYPE_UNSUPPORTED, tier: null });
  });
});
