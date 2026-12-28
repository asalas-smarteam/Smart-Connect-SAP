import { jest } from '@jest/globals';
import {
  S4PriceListClient,
  CONDITION_RECORD_PATH,
  CONDITION_SCALE_PATH,
} from '../../../src/infrastructure/sap/S4PriceListClient.js';

const HEADER = {
  ConditionRecord: '0000418608',
  PricingScaleType: 'A',
  PricingScaleBasis: 'C',
  ConditionScaleQuantityUnit: 'KG',
  ConditionScaleAmountCurrency: '',
  ConditionCurrency: 'USD',
};
const ROWS = [
  {
    ConditionRecord: '0000418608',
    ConditionSequentialNumber: '01',
    ConditionScaleLine: '4',
    ConditionScaleQuantity: '31.000',
    ConditionScaleQuantityUnit: 'KG',
    ConditionScaleAmount: '0.00',
    ConditionScaleAmountCurrency: '',
    ConditionRateValue: '2.6100',
    ConditionCurrency: 'USD',
  },
];

function buildTransport({ header = HEADER, rows = ROWS, failOn = null } = {}) {
  return {
    fetchAll: jest.fn(async ({ path }) => {
      if (failOn === path) throw new Error('boom');
      if (path === CONDITION_RECORD_PATH) return header ? [header] : [];
      if (path === CONDITION_SCALE_PATH) return rows;
      throw new Error(`unexpected path ${path}`);
    }),
  };
}

describe('S4PriceListClient.fetchScale', () => {
  it('reads the header and the rows of the record and normalizes them', async () => {
    const transport = buildTransport();
    const scale = await new S4PriceListClient({ transport }).fetchScale({ conditionRecord: '0000418608' });

    expect(scale).toEqual({
      conditionRecord: '0000418608',
      pricingScaleType: 'A',
      pricingScaleBasis: 'C',
      scaleQuantityUnit: 'KG',
      scaleAmountCurrency: null,
      conditionCurrency: 'USD',
      rows: [{
        sequentialNumber: '01',
        scaleLine: '4',
        scaleQuantity: '31.000',
        scaleQuantityUnit: 'KG',
        scaleAmount: '0.00',
        scaleAmountCurrency: null,
        rateValue: '2.6100',
        conditionCurrency: 'USD',
      }],
    });

    const [headerCall, rowsCall] = transport.fetchAll.mock.calls.map(([options]) => options);
    expect(decodeURIComponent(headerCall.query.$filter)).toBe("ConditionRecord eq '0000418608'");
    expect(headerCall.query.$select).toContain('PricingScaleBasis');
    expect(rowsCall.path).toBe(CONDITION_SCALE_PATH);
    expect(decodeURIComponent(rowsCall.query.$filter)).toBe("ConditionRecord eq '0000418608'");
    expect(rowsCall.query.$select).toContain('ConditionScaleQuantity');
  });

  it('does not read the rows of a record without scale (empty basis)', async () => {
    const transport = buildTransport({ header: { ...HEADER, PricingScaleBasis: '' } });
    const scale = await new S4PriceListClient({ transport }).fetchScale({ conditionRecord: '0000418608' });

    expect(scale.rows).toEqual([]);
    expect(transport.fetchAll).toHaveBeenCalledTimes(1);
  });

  it('returns null when the record is not found or the id is empty', async () => {
    const client = new S4PriceListClient({ transport: buildTransport({ header: null }) });

    expect(await client.fetchScale({ conditionRecord: '0000418608' })).toBeNull();
    expect(await client.fetchScale({ conditionRecord: '  ' })).toBeNull();
  });

  it('lets a transport error through (the use case degrades)', async () => {
    const client = new S4PriceListClient({ transport: buildTransport({ failOn: CONDITION_SCALE_PATH }) });

    await expect(client.fetchScale({ conditionRecord: '0000418608' })).rejects.toThrow('boom');
  });
});
