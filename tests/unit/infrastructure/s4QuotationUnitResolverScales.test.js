import { jest } from '@jest/globals';
import { S4QuotationUnitResolver } from '../../../src/infrastructure/sap/salesDocuments/S4QuotationUnitResolver.js';

const BASE_CONFIG = {
  conditionType: 'ZPR0',
  defaultPriceListType: 'ZC',
  defaultPriceListBySalesArea: { 'ORG/01': 'ZA' },
  customerPrice: false,
};
const candidate = (overrides = {}) => ({
  conditionRecord: '0000000001',
  conditionTable: '502',
  priceListType: 'ZA',
  customer: null,
  material: 'M1',
  conditionRateValue: 4,
  conditionCurrency: 'USD',
  conditionQuantity: 1,
  conditionQuantityUnit: 'KG',
  conditionIsDeleted: false,
  ...overrides,
});
const SCALE = { conditionRecord: '0000000001', pricingScaleType: 'A', pricingScaleBasis: 'C', rows: [] };

function build({ config = BASE_CONFIG, fetchScale = jest.fn(async () => SCALE), withFetchScale = true } = {}) {
  const priceListClient = {
    fetchCustomerSalesAreas: jest.fn().mockResolvedValue([{ PriceListType: 'ZA' }]),
    fetchConditionCandidates: jest.fn(async () => [candidate()]),
    ...(withFetchScale ? { fetchScale } : {}),
  };
  const resolver = new S4QuotationUnitResolver({
    priceListClient,
    priceListConfigRepository: { resolveS4PriceListConfig: jest.fn(async () => config) },
    now: () => new Date('2026-12-24T12:00:00Z'),
  });

  return { resolver, priceListClient, fetchScale };
}

const args = (overrides = {}) => ({
  tenantModels: {},
  customer: '100053',
  salesOrganization: 'org',
  distributionChannel: '01',
  dealCurrency: 'USD',
  conditionType: 'ZPR0',
  materials: ['M1'],
  ...overrides,
});

describe('S4QuotationUnitResolver.resolveListPrices and the s4PriceList options', () => {
  it('both options off: no scale read, no extra fields, no options in the result', async () => {
    const { resolver, fetchScale } = build();

    const result = await resolver.resolveListPrices(args());

    expect(fetchScale).not.toHaveBeenCalled();
    expect(result).toEqual({
      listPricesByMaterial: {
        M1: {
          price: 4, currency: 'USD', conditionQuantity: 1, conditionQuantityUnit: 'KG', source: 'customerPriceList',
        },
      },
      warnings: [],
    });
  });

  it('quantityScales on: reads the scale of the SELECTED record once per material and adds it to the entry', async () => {
    const { resolver, fetchScale } = build({ config: { ...BASE_CONFIG, quantityScales: { enabled: true } } });

    const result = await resolver.resolveListPrices(args({ materials: ['M1', 'M1'] }));

    expect(fetchScale).toHaveBeenCalledTimes(1);
    expect(fetchScale).toHaveBeenCalledWith({ conditionRecord: '0000000001' });
    expect(result.listPricesByMaterial.M1).toMatchObject({ conditionRecord: '0000000001', scale: SCALE, price: 4 });
    expect(result.priceListOptions).toEqual({ quantityScales: true, currencyConversion: null });
  });

  it('quantityScales on, scale read throws: warning, scaleReason, header price kept', async () => {
    const { resolver } = build({
      config: { ...BASE_CONFIG, quantityScales: { enabled: true } },
      fetchScale: jest.fn(async () => { throw new Error('boom'); }),
    });

    const result = await resolver.resolveListPrices(args());

    expect(result.listPricesByMaterial.M1).toMatchObject({ price: 4, scaleReason: 'scale_read_failed' });
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'scale_read_failed', material: 'M1' })]);
  });

  it('quantityScales on, record not found or client without fetchScale: scaleReason', async () => {
    const notFound = build({
      config: { ...BASE_CONFIG, quantityScales: { enabled: true } }, fetchScale: jest.fn(async () => null),
    });
    const noMethod = build({ config: { ...BASE_CONFIG, quantityScales: { enabled: true } }, withFetchScale: false });

    expect((await notFound.resolver.resolveListPrices(args())).listPricesByMaterial.M1.scaleReason)
      .toBe('scale_record_not_found');
    expect((await noMethod.resolver.resolveListPrices(args())).listPricesByMaterial.M1.scaleReason)
      .toBe('scale_read_failed');
  });

  it('currencyConversion on: only reports the option (no scale read)', async () => {
    const { resolver, fetchScale } = build({
      config: { ...BASE_CONFIG, currencyConversion: { enabled: true, maxRateAgeDays: 7 } },
    });

    const result = await resolver.resolveListPrices(args());

    expect(fetchScale).not.toHaveBeenCalled();
    expect(result.priceListOptions).toEqual({
      quantityScales: false, currencyConversion: { enabled: true, maxRateAgeDays: 7 },
    });
    expect(result.listPricesByMaterial.M1).not.toHaveProperty('scale');
  });
});
