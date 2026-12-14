import { jest } from '@jest/globals';
import SyncS4LineItemPricesByPriceList from '../../../src/application/use-cases/SyncS4LineItemPricesByPriceList.js';
import { createSapCallRecorder } from '../../../src/infrastructure/sap/sapCallRecorder.js';
import { buildSelectedWarehouseStockKey } from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

const CANDIDATES = [{
  conditionRecord: '1',
  conditionTable: '502',
  priceListType: 'ZC',
  material: 'M1',
  conditionRateValue: 2,
  conditionCurrency: 'USD',
  conditionQuantity: 1,
  conditionQuantityUnit: 'EA',
  conditionIsDeleted: false,
}];

const CONFIG = {
  isActive: true,
  selectedWarehouseProperty: 'selected_warehouse',
  stockProperty: 'selected_warehouse_stock',
  plantBySalesOrganization: {},
};

const key = (material, plant, storageLocation) => buildSelectedWarehouseStockKey({
  material, plant, storageLocation,
});

function build({
  config = CONFIG,
  stock = new Map(),
  writable = new Set(['selected_warehouse_stock']),
  withFeature = true,
  stockError = null,
  configError = null,
  lineItemStockResolver,
} = {}) {
  const updateLineItems = jest.fn(async () => ({ payload: {}, response: { results: [{ id: '1' }] } }));
  const selectedWarehouseConfigRepository = {
    getConfig: jest.fn(async () => {
      if (configError) {
        throw configError;
      }
      return config;
    }),
  };
  const selectedWarehouseStockResolver = {
    resolveStock: jest.fn(async () => {
      if (stockError) {
        throw stockError;
      }
      return stock;
    }),
  };
  const logger = { warn: jest.fn(), info: jest.fn() };
  const useCase = new SyncS4LineItemPricesByPriceList({
    credentialRepository: {
      resolveS4PriceListConfig: jest.fn(async () => ({
        conditionType: 'ZPR0', currencyProperty: 'cur', defaultPriceListType: 'ZA', defaultPriceListBySalesArea: {},
      })),
      resolveHubspotCredentials: jest.fn(async () => ({})),
      resolveSapCredentials: jest.fn(async () => ({ serviceLayerBaseUrl: 'https://sap' })),
    },
    createPriceListClient: () => ({
      fetchCustomerSalesAreas: async () => [{
        Customer: 'C1', SalesOrganization: 'ORG1', DistributionChannel: '01', Division: 'SC', PriceListType: 'ZC',
      }],
      fetchConditionCandidates: async () => CANDIDATES,
    }),
    hubspotPriceClient: {
      getAccessToken: async () => 'token',
      updateLineItems,
      updateDealAmount: async () => ({ payload: {}, response: {} }),
    },
    buildErrorResponseSnapshot: (error) => ({ message: error.message }),
    buildWebhookSyncErrorEntry: (entry) => entry,
    buildLineItemPriceAudit: (trail) => trail,
    createSapCallRecorder,
    notifyLineItemPriceOutcome: async () => {},
    dateProvider: () => new Date('2026-08-18T00:00:00.000Z'),
    logger,
    ...(lineItemStockResolver ? { lineItemStockResolver } : {}),
    listWritableLineItemPropertyNames: async () => writable,
    ...(withFeature ? { selectedWarehouseConfigRepository, selectedWarehouseStockResolver } : {}),
  });

  return {
    useCase, updateLineItems, selectedWarehouseConfigRepository, selectedWarehouseStockResolver, logger,
  };
}

const CONTEXT = { tenantModels: {}, tenant: {}, tenantKey: 'tenant-a' };

function payload(lineItems, overrides = {}) {
  return {
    dealId: '77',
    customer: 'C1',
    salesOrganization: 'org1',
    distributionChannel: '01',
    lineItems,
    ...overrides,
  };
}

const line = (id, selected, itemCode = 'M1') => ({
  id,
  itemCode,
  quantity: 1,
  properties: selected === undefined ? {} : { selected_warehouse: selected },
});

function sentStock(updateLineItems) {
  return updateLineItems.mock.calls[0][0].enrichedLineItems.map((item) => item.warehouseStockProperties);
}

describe('SyncS4LineItemPricesByPriceList selected warehouse stock', () => {
  it('writes the stock of the selected storage location, plant = sales organization', async () => {
    const { useCase, updateLineItems, selectedWarehouseStockResolver } = build({
      stock: new Map([[key('M1', 'ORG1', '0001'), 12.5]]),
    });

    const result = await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(selectedWarehouseStockResolver.resolveStock).toHaveBeenCalledWith(expect.objectContaining({
      plants: ['ORG1'], storageLocations: ['0001'], itemCodes: ['M1'],
    }));
    expect(sentStock(updateLineItems)).toEqual([{ selected_warehouse_stock: 12.5 }]);
    expect(result.data.lineItems[0].warehouseStockProperties).toEqual({ selected_warehouse_stock: 12.5 });
  });

  it('writes 0 when the selected storage location has no stock', async () => {
    const { useCase, updateLineItems } = build({ stock: new Map() });

    await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(sentStock(updateLineItems)).toEqual([{ selected_warehouse_stock: 0 }]);
  });

  it('uses the configured plant map and sums several plants', async () => {
    const { useCase, updateLineItems, selectedWarehouseStockResolver } = build({
      config: { ...CONFIG, plantBySalesOrganization: { ORG1: ['PA', 'PB'] } },
      stock: new Map([[key('M1', 'PA', '0001'), 2], [key('M1', 'PB', '0001'), 3]]),
    });

    await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(selectedWarehouseStockResolver.resolveStock).toHaveBeenCalledWith(
      expect.objectContaining({ plants: ['PA', 'PB'] })
    );
    expect(sentStock(updateLineItems)).toEqual([{ selected_warehouse_stock: 5 }]);
  });

  it('makes a single S/4 read for all the lines of the deal', async () => {
    const { useCase, updateLineItems, selectedWarehouseStockResolver } = build({
      stock: new Map([[key('M1', 'ORG1', '0001'), 1], [key('M1', 'ORG1', '0002'), 9]]),
    });

    await useCase.execute(payload([line('1', '0001'), line('2', '0002'), line('3', '0001')]), CONTEXT);

    expect(selectedWarehouseStockResolver.resolveStock).toHaveBeenCalledTimes(1);
    expect(selectedWarehouseStockResolver.resolveStock).toHaveBeenCalledWith(expect.objectContaining({
      storageLocations: ['0001', '0002'], itemCodes: ['M1'],
    }));
    expect(sentStock(updateLineItems)).toEqual([
      { selected_warehouse_stock: 1 }, { selected_warehouse_stock: 9 }, { selected_warehouse_stock: 1 },
    ]);
  });

  it('skips lines without a selected warehouse silently and makes no call when none selected', async () => {
    const { useCase, updateLineItems, selectedWarehouseStockResolver, logger } = build();

    await useCase.execute(payload([line('1', undefined), line('2', '  ')]), CONTEXT);

    expect(selectedWarehouseStockResolver.resolveStock).not.toHaveBeenCalled();
    expect(sentStock(updateLineItems)).toEqual([undefined, undefined]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('only writes the lines that have a selection', async () => {
    const { useCase, updateLineItems } = build({ stock: new Map([[key('M1', 'ORG1', '0001'), 4]]) });

    await useCase.execute(payload([line('1', '0001'), line('2', undefined)]), CONTEXT);

    expect(sentStock(updateLineItems)).toEqual([{ selected_warehouse_stock: 4 }, undefined]);
  });

  it('keeps the per-warehouse stock properties and adds the selected one', async () => {
    const { useCase, updateLineItems } = build({
      stock: new Map([[key('M1', 'ORG1', '0001'), 4]]),
      lineItemStockResolver: {
        resolveStockProperties: async () => new Map([['M1', { stock_a: 7 }]]),
      },
      writable: new Set(['stock_a', 'selected_warehouse_stock']),
    });

    await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(sentStock(updateLineItems)).toEqual([{ stock_a: 7, selected_warehouse_stock: 4 }]);
  });

  it('does nothing and makes no S/4 call when the feature is off (no config)', async () => {
    const { useCase, updateLineItems, selectedWarehouseStockResolver } = build({ config: null });

    const result = await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(selectedWarehouseStockResolver.resolveStock).not.toHaveBeenCalled();
    expect(sentStock(updateLineItems)).toEqual([undefined]);
    expect(result.audit.rounds[0]).not.toHaveProperty('selectedWarehouseStock');
  });

  it('does nothing when the dependencies are not wired', async () => {
    const { useCase, updateLineItems } = build({ withFeature: false });

    await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(sentStock(updateLineItems)).toEqual([undefined]);
  });

  it('never fails the price when the S/4 read fails: logs, audits and writes prices only', async () => {
    const { useCase, updateLineItems, logger } = build({ stockError: new Error('S4 down') });

    const result = await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(result.data.lineItems[0].Price).toBe(2);
    expect(sentStock(updateLineItems)).toEqual([undefined]);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'S4 down' }));
    expect(result.audit.rounds[0].selectedWarehouseStock.error).toEqual({ message: 'S4 down' });
  });

  it('never fails the price when the config read throws', async () => {
    const { useCase, updateLineItems } = build({ configError: new Error('mongo down') });

    const result = await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(result.data.lineItems).toHaveLength(1);
    expect(sentStock(updateLineItems)).toEqual([undefined]);
  });

  describe('PLANT-LOCATION values and the per-plant allowlist', () => {
    const PLANT_CONFIG = {
      ...CONFIG,
      plantBySalesOrganization: { ORG1: ['PLANT_A'] },
    };

    it('reads the location of a PLANT-LOCATION value for the resolved plant', async () => {
      const { useCase, updateLineItems, selectedWarehouseStockResolver } = build({
        config: PLANT_CONFIG,
        stock: new Map([[key('M1', 'PLANT_A', '0001'), 7]]),
      });

      await useCase.execute(payload([line('1', 'plant_a-0001')]), CONTEXT);

      expect(selectedWarehouseStockResolver.resolveStock).toHaveBeenCalledWith(expect.objectContaining({
        plants: ['PLANT_A'], storageLocations: ['0001'],
      }));
      expect(sentStock(updateLineItems)).toEqual([{ selected_warehouse_stock: 7 }]);
    });

    it('keeps a legacy bare location working', async () => {
      const { useCase, updateLineItems } = build({
        config: PLANT_CONFIG,
        stock: new Map([[key('M1', 'PLANT_A', '0002'), 3]]),
      });

      await useCase.execute(payload([line('1', '0002')]), CONTEXT);

      expect(sentStock(updateLineItems)).toEqual([{ selected_warehouse_stock: 3 }]);
    });

    describe('allowlist (allowedWarehousesByPlant)', () => {
      const ALLOW_CONFIG = { ...PLANT_CONFIG, allowedWarehousesByPlant: { PLANT_A: ['0001', '0002'] } };

      it('treats a plant absent from the allowlist as fully allowed', async () => {
        const { useCase, updateLineItems } = build({
          config: { ...ALLOW_CONFIG, allowedWarehousesByPlant: { PLANT_Z: ['9999'] } },
          stock: new Map([[key('M1', 'PLANT_A', '0777'), 2]]),
        });

        await useCase.execute(payload([line('1', 'PLANT_A-0777')]), CONTEXT);

        expect(sentStock(updateLineItems)).toEqual([{ selected_warehouse_stock: 2 }]);
      });

      it('serves a listed location, bare or plant-qualified', async () => {
        const { useCase, updateLineItems } = build({
          config: ALLOW_CONFIG,
          stock: new Map([[key('M1', 'PLANT_A', '0001'), 4]]),
        });

        await useCase.execute(payload([line('1', 'PLANT_A-0001'), line('2', '0001')]), CONTEXT);

        expect(sentStock(updateLineItems)).toEqual([{ selected_warehouse_stock: 4 }, { selected_warehouse_stock: 4 }]);
      });

      it('clears the stock and audits a location that is not in the allowlist', async () => {
        const { useCase, updateLineItems, selectedWarehouseStockResolver } = build({ config: ALLOW_CONFIG });

        const result = await useCase.execute(payload([line('1', 'PLANT_A-0999'), line('2', '0999')]), CONTEXT);

        expect(selectedWarehouseStockResolver.resolveStock).not.toHaveBeenCalled();
        expect(sentStock(updateLineItems)).toEqual([{ selected_warehouse_stock: '' }, { selected_warehouse_stock: '' }]);
        expect(result.audit.rounds[0].selectedWarehouseStock.warnings.map((warning) => warning.code))
          .toEqual(['warehouseNotAllowed', 'warehouseNotAllowed']);
        expect(result.audit.rounds[0].selectedWarehouseStock.warnings[0]).toEqual(expect.objectContaining({
          lineItemId: '1', value: 'PLANT_A-0999', plant: 'PLANT_A', location: '0999',
        }));
      });

      it('mixes allowed, not allowed and mismatched lines in one event', async () => {
        const { useCase, updateLineItems, selectedWarehouseStockResolver } = build({
          config: ALLOW_CONFIG,
          stock: new Map([[key('M1', 'PLANT_A', '0002'), 6]]),
        });

        await useCase.execute(payload([
          line('1', 'PLANT_A-0002'), line('2', 'PLANT_A-0999', 'M9'), line('3', 'PLANT_B-0002', 'M8'),
        ]), CONTEXT);

        expect(selectedWarehouseStockResolver.resolveStock).toHaveBeenCalledTimes(1);
        expect(selectedWarehouseStockResolver.resolveStock).toHaveBeenCalledWith(expect.objectContaining({
          plants: ['PLANT_A'], storageLocations: ['0002'], itemCodes: ['M1'],
        }));
        expect(sentStock(updateLineItems)).toEqual([
          { selected_warehouse_stock: 6 }, { selected_warehouse_stock: '' }, { selected_warehouse_stock: '' },
        ]);
      });
    });

    it('clears the stock and audits a plant mismatch, without reading S/4 for that line', async () => {
      const { useCase, updateLineItems, selectedWarehouseStockResolver } = build({ config: PLANT_CONFIG });

      const result = await useCase.execute(payload([line('1', 'PLANT_B-0001')]), CONTEXT);

      expect(selectedWarehouseStockResolver.resolveStock).not.toHaveBeenCalled();
      expect(sentStock(updateLineItems)).toEqual([{ selected_warehouse_stock: '' }]);
      expect(result.data.lineItems[0].Price).toBe(2);
      expect(result.audit.rounds[0].selectedWarehouseStock.warnings).toEqual([{
        code: 'warehousePlantMismatch',
        lineItemId: '1',
        value: 'PLANT_B-0001',
        plant: 'PLANT_B',
        location: '0001',
        message: expect.any(String),
      }]);
    });

    it('mixes valid and invalid lines: invalid ones add nothing to the S/4 read', async () => {
      const { useCase, updateLineItems, selectedWarehouseStockResolver } = build({
        config: PLANT_CONFIG,
        stock: new Map([[key('M1', 'PLANT_A', '0001'), 5]]),
      });

      await useCase.execute(payload([
        line('1', 'PLANT_A-0001'), line('2', 'PLANT_B-0002'), line('3', 'PLANT_C-0999', 'M9'),
      ]), CONTEXT);

      expect(selectedWarehouseStockResolver.resolveStock).toHaveBeenCalledTimes(1);
      expect(selectedWarehouseStockResolver.resolveStock).toHaveBeenCalledWith(expect.objectContaining({
        plants: ['PLANT_A'], storageLocations: ['0001'], itemCodes: ['M1'],
      }));
      expect(sentStock(updateLineItems)[0]).toEqual({ selected_warehouse_stock: 5 });
      expect(sentStock(updateLineItems)[1]).toEqual({ selected_warehouse_stock: '' });
      expect(sentStock(updateLineItems)[2]).toEqual({ selected_warehouse_stock: '' });
    });

    it('skips a malformed value with a warning and leaves the line untouched', async () => {
      const { useCase, updateLineItems, selectedWarehouseStockResolver } = build({ config: PLANT_CONFIG });

      const result = await useCase.execute(payload([line('1', '-0001')]), CONTEXT);

      expect(selectedWarehouseStockResolver.resolveStock).not.toHaveBeenCalled();
      expect(sentStock(updateLineItems)).toEqual([undefined]);
      expect(result.audit.rounds[0].selectedWarehouseStock.warnings[0])
        .toEqual(expect.objectContaining({ code: 'warehouseValueInvalid', lineItemId: '1', value: '-0001' }));
    });
  });

  it('skips with a warning, without an S/4 call, when the stock property is not writable', async () => {
    const { useCase, updateLineItems, selectedWarehouseStockResolver, logger } = build({
      writable: new Set(['other']),
    });

    const result = await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(selectedWarehouseStockResolver.resolveStock).not.toHaveBeenCalled();
    expect(sentStock(updateLineItems)).toEqual([undefined]);
    expect(logger.warn).toHaveBeenCalled();
    expect(result.audit.rounds[0].selectedWarehouseStock.warnings).toEqual([
      expect.objectContaining({ code: 'stockPropertyNotWritable', property: 'selected_warehouse_stock' }),
    ]);
  });
});
