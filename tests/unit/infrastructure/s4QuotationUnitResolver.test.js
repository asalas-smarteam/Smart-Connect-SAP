import { jest } from '@jest/globals';
import { S4QuotationUnitResolver } from '../../../src/infrastructure/sap/salesDocuments/S4QuotationUnitResolver.js';

const tenantModels = {};
const priceListConfig = {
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
  validityStartDate: null,
  material: 'M1',
  conditionRateValue: 1020,
  conditionCurrency: 'USD',
  conditionQuantity: 1000,
  conditionQuantityUnit: 'KG',
  conditionIsDeleted: false,
  ...overrides,
});

function build({ candidatesByMaterial = {}, salesAreas = [{ PriceListType: 'ZA' }], config = priceListConfig, failMaterial = null } = {}) {
  const priceListClient = {
    fetchCustomerSalesAreas: jest.fn().mockResolvedValue(salesAreas),
    fetchConditionCandidates: jest.fn(async ({ material }) => {
      if (material === failMaterial) {
        throw new Error('gateway timeout');
      }
      return candidatesByMaterial[material] ?? [];
    }),
  };
  const priceListConfigRepository = {
    resolveS4PriceListConfig: jest.fn(async () => {
      if (config instanceof Error) {
        throw config;
      }
      return config;
    }),
  };
  const resolver = new S4QuotationUnitResolver({
    priceListClient, priceListConfigRepository, now: () => new Date('2026-12-24T12:00:00Z'),
  });
  return { resolver, priceListClient, priceListConfigRepository };
}

const args = (overrides = {}) => ({
  tenantModels,
  customer: '100053',
  salesOrganization: 'org',
  distributionChannel: '01',
  dealCurrency: 'USD',
  conditionType: 'ZPR0',
  materials: ['M1'],
  ...overrides,
});

describe('S4QuotationUnitResolver', () => {
  it('returns the unit of the ZPR0 record selected by the price-list resolution (any unit, not only KG)', async () => {
    const { resolver, priceListClient } = build({
      candidatesByMaterial: {
        M1: [candidate({ conditionQuantityUnit: 'GLN' })],
        M2: [candidate({ material: 'M2', conditionQuantityUnit: 'UN' })],
      },
    });

    const result = await resolver.resolveUnits(args({ materials: ['M1', 'M2'] }));

    expect(result.unitsByMaterial).toEqual({ M1: 'GLN', M2: 'UN' });
    expect(result.warnings).toEqual([]);
    expect(priceListClient.fetchCustomerSalesAreas).toHaveBeenCalledTimes(1);
    expect(priceListClient.fetchCustomerSalesAreas).toHaveBeenCalledWith('100053', {
      salesOrganization: 'ORG', distributionChannel: '01',
    });
    expect(priceListClient.fetchConditionCandidates).toHaveBeenCalledWith({
      conditionType: 'ZPR0',
      material: 'M1',
      salesArea: { salesOrganization: 'ORG', distributionChannel: '01', division: null },
      date: new Date('2026-12-24T12:00:00Z'),
    });
  });

  it('reads each material once even when it repeats', async () => {
    const { resolver, priceListClient } = build({ candidatesByMaterial: { M1: [candidate()] } });

    await resolver.resolveUnits(args({ materials: ['M1', 'M1'] }));

    expect(priceListClient.fetchConditionCandidates).toHaveBeenCalledTimes(1);
  });

  it('uses the customer list first and the area default list second', async () => {
    const { resolver } = build({
      salesAreas: [{ PriceListType: 'ZB' }],
      candidatesByMaterial: {
        M1: [
          candidate({ priceListType: 'ZB', conditionQuantityUnit: 'LB' }),
          candidate({ conditionRecord: '2', priceListType: 'ZA', conditionQuantityUnit: 'KG' }),
        ],
      },
    });

    expect((await resolver.resolveUnits(args())).unitsByMaterial).toEqual({ M1: 'LB' });
  });

  it('falls back to the area default list when the customer has no list', async () => {
    const { resolver } = build({
      salesAreas: [{ PriceListType: '' }],
      candidatesByMaterial: { M1: [candidate({ priceListType: 'ZA', conditionQuantityUnit: 'CJ' })] },
    });

    expect((await resolver.resolveUnits(args())).unitsByMaterial).toEqual({ M1: 'CJ' });
  });

  it('still returns the unit when the record currency differs from the deal currency', async () => {
    const { resolver } = build({
      candidatesByMaterial: { M1: [candidate({ conditionCurrency: 'DOP', conditionQuantityUnit: 'ROL' })] },
    });

    const result = await resolver.resolveUnits(args({ dealCurrency: 'USD' }));

    expect(result.unitsByMaterial).toEqual({ M1: 'ROL' });
    expect(result.warnings).toEqual([]);
  });

  it('warns and returns no unit when no ZPR0 record applies', async () => {
    const { resolver } = build({ candidatesByMaterial: { M1: [] } });

    const result = await resolver.resolveUnits(args());

    expect(result.unitsByMaterial).toEqual({});
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'unit_not_found', material: 'M1' })]);
  });

  it('warns when the record has no unit', async () => {
    const { resolver } = build({ candidatesByMaterial: { M1: [candidate({ conditionQuantityUnit: null })] } });

    const result = await resolver.resolveUnits(args());

    expect(result.unitsByMaterial).toEqual({});
    expect(result.warnings[0]).toMatchObject({ code: 'unit_not_found', material: 'M1' });
  });

  it('a failed read of one material does not stop the others and never throws', async () => {
    const { resolver } = build({
      failMaterial: 'M1',
      candidatesByMaterial: { M2: [candidate({ material: 'M2', conditionQuantityUnit: 'M' })] },
    });

    const result = await resolver.resolveUnits(args({ materials: ['M1', 'M2'] }));

    expect(result.unitsByMaterial).toEqual({ M2: 'M' });
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'unit_lookup_failed', material: 'M1', message: expect.stringContaining('gateway timeout') }),
    ]);
  });

  it('a missing s4PriceList config yields one warning and no units, without throwing', async () => {
    const { resolver, priceListClient } = build({ config: new Error('Configuration s4PriceList is required') });

    const result = await resolver.resolveUnits(args());

    expect(result.unitsByMaterial).toEqual({});
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'unit_lookup_failed' })]);
    expect(priceListClient.fetchConditionCandidates).not.toHaveBeenCalled();
  });

  it('a failed customer sales area read yields a warning and no units', async () => {
    const { resolver, priceListClient } = build();
    priceListClient.fetchCustomerSalesAreas.mockRejectedValue(new Error('boom'));

    const result = await resolver.resolveUnits(args());

    expect(result.unitsByMaterial).toEqual({});
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'unit_lookup_failed' })]);
  });

  it('uses the condition type of the price-list config when none is given', async () => {
    const { resolver, priceListClient } = build({
      candidatesByMaterial: { M1: [candidate()] },
      config: { ...priceListConfig, conditionType: 'ZPRX' },
    });

    await resolver.resolveUnits(args({ conditionType: null }));

    expect(priceListClient.fetchConditionCandidates.mock.calls[0][0].conditionType).toBe('ZPRX');
  });
});

describe('S4QuotationUnitResolver.resolveListPrices', () => {
  it('returns the unit price, currency and pricing quantity of the selected record', async () => {
    const { resolver } = build({
      candidatesByMaterial: { M1: [candidate({ conditionRateValue: 2700, conditionQuantity: 1000 })] },
    });

    const result = await resolver.resolveListPrices(args());

    expect(result.warnings).toEqual([]);
    expect(result.listPricesByMaterial.M1).toEqual({
      price: 2.7,
      currency: 'USD',
      conditionQuantity: 1000,
      conditionQuantityUnit: 'KG',
      source: 'customerPriceList',
    });
  });

  it('uses the same selection as the unit lookup and reads each material once', async () => {
    const { resolver, priceListClient } = build({
      candidatesByMaterial: {
        M1: [candidate(), candidate({ conditionRecord: '0000000002', priceListType: 'ZC', conditionRateValue: 500 })],
      },
    });

    const result = await resolver.resolveListPrices(args({ materials: ['M1', 'M1'] }));

    expect(priceListClient.fetchConditionCandidates).toHaveBeenCalledTimes(1);
    expect(result.listPricesByMaterial.M1.price).toBeCloseTo(1.02);
  });

  it('returns the record currency as it is, without converting it', async () => {
    const { resolver } = build({
      candidatesByMaterial: { M1: [candidate({ conditionCurrency: 'DOP' })] },
    });

    const result = await resolver.resolveListPrices(args({ dealCurrency: 'USD' }));

    expect(result.listPricesByMaterial.M1.currency).toBe('DOP');
  });

  it('leaves out a material without an applicable record, without a warning', async () => {
    const { resolver } = build({ candidatesByMaterial: {} });

    const result = await resolver.resolveListPrices(args());

    expect(result).toEqual({ listPricesByMaterial: {}, warnings: [] });
  });

  it('a failed read of one material does not stop the others and never throws', async () => {
    const { resolver } = build({
      candidatesByMaterial: { M1: [candidate()], M2: [candidate({ material: 'M2' })] },
      failMaterial: 'M1',
    });

    const result = await resolver.resolveListPrices(args({ materials: ['M1', 'M2'] }));

    expect(Object.keys(result.listPricesByMaterial)).toEqual(['M2']);
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'list_price_lookup_failed', material: 'M1' })]);
  });

  it('a failed context read yields one warning and no prices, without throwing', async () => {
    const { resolver, priceListClient } = build({ config: new Error('no config') });

    const result = await resolver.resolveListPrices(args());

    expect(result.listPricesByMaterial).toEqual({});
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'list_price_lookup_failed' })]);
    expect(priceListClient.fetchConditionCandidates).not.toHaveBeenCalled();
  });

  it('reads nothing without materials', async () => {
    const { resolver, priceListConfigRepository } = build();

    const result = await resolver.resolveListPrices(args({ materials: [] }));

    expect(result).toEqual({ listPricesByMaterial: {}, warnings: [] });
    expect(priceListConfigRepository.resolveS4PriceListConfig).not.toHaveBeenCalled();
  });
});
