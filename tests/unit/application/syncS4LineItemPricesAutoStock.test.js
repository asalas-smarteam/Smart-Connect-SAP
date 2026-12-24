import { jest } from '@jest/globals';
import SyncS4LineItemPricesByPriceList from '../../../src/application/use-cases/SyncS4LineItemPricesByPriceList.js';
import { createSapCallRecorder } from '../../../src/infrastructure/sap/sapCallRecorder.js';
import { normalizeSelectedWarehouseStockConfig } from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

const CANDIDATES = [{
  conditionRecord: '1',
  conditionTable: '502',
  priceListType: 'ZC',
  material: 'MAT1',
  conditionRateValue: 2,
  conditionCurrency: 'USD',
  conditionQuantity: 1,
  conditionQuantityUnit: 'EA',
  conditionIsDeleted: false,
}];

const AUTO_CONFIG = normalizeSelectedWarehouseStockConfig({
  isActive: true,
  plantBySalesOrganization: { P100: 'P999' },
  allowedWarehousesByPlant: { P100: ['W01'] },
  autoStock: { isActive: true },
});
const LEGACY_CONFIG = normalizeSelectedWarehouseStockConfig({
  isActive: true, selectedWarehouseProperty: 'selected_warehouse', stockProperty: 'selected_stock',
});

const ALL_WRITABLE = new Set(['stock_total', 'lotes_detalle', 'selected_stock']);

const stockRow = (overrides = {}) => ({
  Material: 'MAT1',
  Plant: 'P100',
  StorageLocation: 'W01',
  Batch: 'B-001',
  InventorySpecialStockType: '',
  InventoryStockType: '01',
  MatlWrhsStkQtyInMatlBaseUnit: '26000',
  ...overrides,
});

const DEFAULT_ROWS = {
  stockRows: [
    stockRow(),
    stockRow({ StorageLocation: 'W02', Batch: 'B-002', MatlWrhsStkQtyInMatlBaseUnit: '475' }),
  ],
  batchRows: [
    { Material: 'MAT1', Batch: 'B-001', ShelfLifeExpirationDate: '2028-12-01T00:00:00.000Z' },
    { Material: 'MAT1', Batch: 'B-002', ShelfLifeExpirationDate: '2028-12-01T00:00:00.000Z' },
  ],
};

function build({
  config = AUTO_CONFIG, rows = DEFAULT_ROWS, batchError = null, writable = ALL_WRITABLE,
} = {}) {
  const updateLineItems = jest.fn(async () => ({ payload: {}, response: { results: [{ id: '1' }] } }));
  const selectedWarehouseStockResolver = { resolveStock: jest.fn(async () => new Map()) };
  const selectedWarehouseBatchResolver = {
    resolveBatchRows: jest.fn(async () => {
      if (batchError) {
        throw batchError;
      }
      return rows;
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
        Customer: 'C1', SalesOrganization: 'P100', DistributionChannel: '01', Division: 'SC', PriceListType: 'ZC',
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
    dateProvider: () => new Date('2026-12-14T10:00:00.000Z'),
    logger,
    listWritableLineItemPropertyNames: async () => writable,
    selectedWarehouseConfigRepository: { getConfig: jest.fn(async () => config) },
    selectedWarehouseStockResolver,
    selectedWarehouseBatchResolver,
  });

  return {
    useCase, updateLineItems, selectedWarehouseBatchResolver, selectedWarehouseStockResolver, logger,
  };
}

const CONTEXT = { tenantModels: {}, tenant: {}, tenantKey: 'tenant-a' };

const payload = (lineItems, salesOrganization = 'p100') => ({
  dealId: '77', customer: 'C1', salesOrganization, distributionChannel: '01', lineItems,
});

const line = (id, itemCode = 'MAT1', properties = {}) => ({
  id, itemCode, quantity: 1, properties,
});

const sentProperties = (updateLineItems) => updateLineItems.mock.calls[0][0]
  .enrichedLineItems.map((item) => item.warehouseStockProperties);

describe('SyncS4LineItemPricesByPriceList auto stock', () => {
  it('writes the total and the batch detail for every line without a warehouse selection', async () => {
    const { useCase, updateLineItems, selectedWarehouseBatchResolver, selectedWarehouseStockResolver } = build();

    const result = await useCase.execute(payload([line('1')]), CONTEXT);

    expect(sentProperties(updateLineItems)).toEqual([{
      stock_total: 26000,
      lotes_detalle: 'P100 - W01 - B-001 - vence 2028-12-01 - 26,000',
    }]);
    expect(selectedWarehouseStockResolver.resolveStock).not.toHaveBeenCalled();
    expect(selectedWarehouseBatchResolver.resolveBatchRows).toHaveBeenCalledTimes(1);
    expect(result.audit.rounds[0].selectedWarehouseStock).toEqual(
      expect.objectContaining({ warnings: [], plants: ['P100'], lineCount: 1, autoStock: true })
    );
  });

  it('uses the sales organization as the plant and ignores plantBySalesOrganization and the line warehouse', async () => {
    const { useCase, selectedWarehouseBatchResolver } = build();

    await useCase.execute(payload([line('1', 'MAT1', { selected_warehouse: 'W02' })]), CONTEXT);

    expect(selectedWarehouseBatchResolver.resolveBatchRows).toHaveBeenCalledWith(expect.objectContaining({
      plants: ['P100'], storageLocations: ['W01'], itemCodes: ['MAT1'], allLocations: true,
    }));
  });

  it('processes every line, one read for all the materials, and writes 0 and an empty detail without stock', async () => {
    const { useCase, updateLineItems, selectedWarehouseBatchResolver } = build({
      rows: { stockRows: [stockRow({ Batch: '', MatlWrhsStkQtyInMatlBaseUnit: '12.5' })], batchRows: [] },
    });
    const candidates = [...CANDIDATES, { ...CANDIDATES[0], conditionRecord: '2', material: 'MAT2' }];

    useCase.createPriceListClient = () => ({
      fetchCustomerSalesAreas: async () => [{
        Customer: 'C1', SalesOrganization: 'P100', DistributionChannel: '01', Division: 'SC', PriceListType: 'ZC',
      }],
      fetchConditionCandidates: async () => candidates,
    });

    await useCase.execute(payload([line('1'), line('2', 'MAT2')]), CONTEXT);

    expect(selectedWarehouseBatchResolver.resolveBatchRows).toHaveBeenCalledTimes(1);
    expect(sentProperties(updateLineItems)).toEqual([
      { stock_total: 12.5, lotes_detalle: '' },
      { stock_total: 0, lotes_detalle: '' },
    ]);
  });

  it('keeps existing values untouched when S/4 fails', async () => {
    const { useCase, updateLineItems, logger } = build({ batchError: new Error('S/4 down') });

    const result = await useCase.execute(payload([line('1')]), CONTEXT);

    expect(sentProperties(updateLineItems)).toEqual([undefined]);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'S/4 down' }));
    expect(result.audit.rounds[0].selectedWarehouseStock.error).toEqual({ message: 'S/4 down' });
  });

  it('skips a property that is not writable and keeps the other one', async () => {
    const { useCase, updateLineItems } = build({ writable: new Set(['stock_total']) });

    const result = await useCase.execute(payload([line('1')]), CONTEXT);

    expect(sentProperties(updateLineItems)).toEqual([{ stock_total: 26000 }]);
    expect(result.audit.rounds[0].selectedWarehouseStock.warnings).toEqual([
      expect.objectContaining({ code: 'stockPropertyNotWritable', property: 'lotes_detalle' }),
    ]);
  });

  it('makes no S/4 call when none of the properties is writable', async () => {
    const { useCase, updateLineItems, selectedWarehouseBatchResolver } = build({ writable: new Set() });

    await useCase.execute(payload([line('1')]), CONTEXT);

    expect(selectedWarehouseBatchResolver.resolveBatchRows).not.toHaveBeenCalled();
    expect(sentProperties(updateLineItems)).toEqual([undefined]);
  });

  it('is off by default: the legacy selection flow behaves as before', async () => {
    const { useCase, updateLineItems, selectedWarehouseBatchResolver, selectedWarehouseStockResolver } = build({
      config: LEGACY_CONFIG,
    });

    await useCase.execute(payload([line('1')]), CONTEXT);

    // No line has a selection: nothing is read and nothing is written.
    expect(selectedWarehouseStockResolver.resolveStock).not.toHaveBeenCalled();
    expect(selectedWarehouseBatchResolver.resolveBatchRows).not.toHaveBeenCalled();
    expect(sentProperties(updateLineItems)).toEqual([undefined]);
  });

  it('is off when the stored config has no selection properties and no active autoStock', async () => {
    const config = normalizeSelectedWarehouseStockConfig({ isActive: true, autoStock: { isActive: false } });
    const { useCase, selectedWarehouseBatchResolver } = build({ config });

    await useCase.execute(payload([line('1')]), CONTEXT);

    expect(config).toBeNull();
    expect(selectedWarehouseBatchResolver.resolveBatchRows).not.toHaveBeenCalled();
  });
});
