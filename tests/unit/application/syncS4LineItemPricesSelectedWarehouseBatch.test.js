import { jest } from '@jest/globals';
import SyncS4LineItemPricesByPriceList from '../../../src/application/use-cases/SyncS4LineItemPricesByPriceList.js';
import { createSapCallRecorder } from '../../../src/infrastructure/sap/sapCallRecorder.js';
import { buildSelectedWarehouseStockKey } from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';
import { normalizeSelectedWarehouseStockConfig } from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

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

const RAW_CONFIG = {
  isActive: true,
  selectedWarehouseProperty: 'selected_warehouse',
  stockProperty: 'selected_warehouse_stock',
  batchExpiry: { isActive: true, horizonDays: 30 },
};
const CONFIG = normalizeSelectedWarehouseStockConfig(RAW_CONFIG);

const BATCH_PROPERTIES = [
  'lote_proximo_vencer', 'fecha_vencimiento_proxima', 'dias_para_vencer', 'lotes_detalle',
];
const ALL_WRITABLE = new Set(['selected_warehouse_stock', ...BATCH_PROPERTIES]);

const stockRow = (overrides = {}) => ({
  Material: 'M1',
  Plant: 'ORG1',
  StorageLocation: '0001',
  Batch: 'B1',
  InventorySpecialStockType: '',
  InventoryStockType: '01',
  MatlWrhsStkQtyInMatlBaseUnit: '5',
  ...overrides,
});

const DEFAULT_ROWS = {
  stockRows: [stockRow()],
  batchRows: [{ Material: 'M1', Batch: 'B1', ShelfLifeExpirationDate: '2026-12-24T00:00:00.000Z' }],
};

function build({
  config = CONFIG,
  rows = DEFAULT_ROWS,
  batchError = null,
  writable = ALL_WRITABLE,
  withBatchResolver = true,
} = {}) {
  const updateLineItems = jest.fn(async () => ({ payload: {}, response: { results: [{ id: '1' }] } }));
  const selectedWarehouseStockResolver = {
    resolveStock: jest.fn(async () => new Map([[
      buildSelectedWarehouseStockKey({ material: 'M1', plant: 'ORG1', storageLocation: '0001' }), 5,
    ]])),
  };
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
    dateProvider: () => new Date('2026-12-14T10:00:00.000Z'),
    logger,
    listWritableLineItemPropertyNames: async () => writable,
    selectedWarehouseConfigRepository: { getConfig: jest.fn(async () => config) },
    selectedWarehouseStockResolver,
    ...(withBatchResolver ? { selectedWarehouseBatchResolver } : {}),
  });

  return {
    useCase, updateLineItems, selectedWarehouseBatchResolver, selectedWarehouseStockResolver, logger,
  };
}

const CONTEXT = { tenantModels: {}, tenant: {}, tenantKey: 'tenant-a' };

function payload(lineItems) {
  return {
    dealId: '77', customer: 'C1', salesOrganization: 'org1', distributionChannel: '01', lineItems,
  };
}

const line = (id, selected, itemCode = 'M1') => ({
  id,
  itemCode,
  quantity: 1,
  properties: selected === undefined ? {} : { selected_warehouse: selected },
});

const sentProperties = (updateLineItems) => updateLineItems.mock.calls[0][0]
  .enrichedLineItems.map((item) => item.warehouseStockProperties);

describe('SyncS4LineItemPricesByPriceList selected warehouse batch expiry', () => {
  it('writes the batch expiry of the selected warehouse together with the stock', async () => {
    const { useCase, updateLineItems, selectedWarehouseBatchResolver } = build();

    const result = await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(selectedWarehouseBatchResolver.resolveBatchRows).toHaveBeenCalledWith(expect.objectContaining({
      plants: ['ORG1'], storageLocations: ['0001'], itemCodes: ['M1'],
    }));
    expect(sentProperties(updateLineItems)).toEqual([{
      selected_warehouse_stock: 5,
      lote_proximo_vencer: 'B1',
      fecha_vencimiento_proxima: '2026-12-24',
      dias_para_vencer: 10,
      lotes_detalle: 'B1 · vence 2026-12-24 · 5.000 · ORG1/0001',
    }]);
    expect(result.audit.rounds[0].selectedWarehouseStock.batchExpiry).toEqual(
      expect.objectContaining({ warnings: [], lineCount: 1 })
    );
  });

  it('writes empty strings (not 0) when the material has no batches in that warehouse', async () => {
    const { useCase, updateLineItems } = build({ rows: { stockRows: [], batchRows: [] } });

    await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(sentProperties(updateLineItems)).toEqual([{
      selected_warehouse_stock: 5,
      lote_proximo_vencer: '',
      fecha_vencimiento_proxima: '',
      dias_para_vencer: '',
      lotes_detalle: '',
    }]);
  });

  it('reads S/4 once for all lines, never once per line, and handles each warehouse apart', async () => {
    const { useCase, updateLineItems, selectedWarehouseBatchResolver } = build({
      rows: {
        stockRows: [
          stockRow({ StorageLocation: '0001', Batch: 'B1' }),
          stockRow({ StorageLocation: '0002', Batch: 'B2' }),
        ],
        batchRows: [
          { Material: 'M1', Batch: 'B1', ShelfLifeExpirationDate: '2026-12-24T00:00:00.000Z' },
          { Material: 'M1', Batch: 'B2', ShelfLifeExpirationDate: '2027-02-01T00:00:00.000Z' },
        ],
      },
    });

    await useCase.execute(payload([line('1', '0001'), line('2', '0002'), line('3', '0001')]), CONTEXT);

    expect(selectedWarehouseBatchResolver.resolveBatchRows).toHaveBeenCalledTimes(1);
    expect(selectedWarehouseBatchResolver.resolveBatchRows).toHaveBeenCalledWith(expect.objectContaining({
      storageLocations: ['0001', '0002'],
    }));
    expect(sentProperties(updateLineItems).map((props) => props?.lote_proximo_vencer)).toEqual(['B1', 'B2', 'B1']);
  });

  it('clears the stock and the four batch properties of an invalid line, and reads only for valid ones', async () => {
    const config = normalizeSelectedWarehouseStockConfig({
      ...RAW_CONFIG,
      plantBySalesOrganization: { ORG1: ['PLANT_A'] },
    });
    const { useCase, updateLineItems, selectedWarehouseBatchResolver } = build({
      config,
      rows: {
        stockRows: [stockRow({ Plant: 'PLANT_A' })],
        batchRows: [{ Material: 'M1', Batch: 'B1', ShelfLifeExpirationDate: '2026-12-24T00:00:00.000Z' }],
      },
    });

    await useCase.execute(payload([line('1', 'PLANT_A-0001'), line('2', 'PLANT_B-0500', 'M9')]), CONTEXT);

    expect(selectedWarehouseBatchResolver.resolveBatchRows).toHaveBeenCalledTimes(1);
    expect(selectedWarehouseBatchResolver.resolveBatchRows).toHaveBeenCalledWith(expect.objectContaining({
      plants: ['PLANT_A'], storageLocations: ['0001'], itemCodes: ['M1'],
    }));
    const [valid, cleared] = sentProperties(updateLineItems);
    expect(valid.lote_proximo_vencer).toBe('B1');
    expect(cleared).toEqual({
      selected_warehouse_stock: '',
      lote_proximo_vencer: '',
      fecha_vencimiento_proxima: '',
      dias_para_vencer: '',
      lotes_detalle: '',
    });
  });

  it('makes no S/4 call at all when every selected line is invalid', async () => {
    const { useCase, selectedWarehouseBatchResolver, selectedWarehouseStockResolver } = build();

    await useCase.execute(payload([line('1', 'OTHR-0500')]), CONTEXT);

    expect(selectedWarehouseBatchResolver.resolveBatchRows).not.toHaveBeenCalled();
    expect(selectedWarehouseStockResolver.resolveStock).not.toHaveBeenCalled();
  });

  it('leaves lines without a selected warehouse untouched', async () => {
    const { useCase, updateLineItems } = build();

    await useCase.execute(payload([line('1', '0001'), line('2', undefined)]), CONTEXT);

    expect(sentProperties(updateLineItems)[1]).toBeUndefined();
  });

  it('makes no extra S/4 call when batchExpiry is off or the resolver is not wired', async () => {
    const off = build({ config: normalizeSelectedWarehouseStockConfig({ ...RAW_CONFIG, batchExpiry: { isActive: false } }) });
    const unwired = build({ withBatchResolver: false });

    await off.useCase.execute(payload([line('1', '0001')]), CONTEXT);
    await unwired.useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(off.selectedWarehouseBatchResolver.resolveBatchRows).not.toHaveBeenCalled();
    expect(sentProperties(off.updateLineItems)).toEqual([{ selected_warehouse_stock: 5 }]);
    expect(sentProperties(unwired.updateLineItems)).toEqual([{ selected_warehouse_stock: 5 }]);
  });

  it('never fails the price nor the stock when the batch read fails: logs and audits', async () => {
    const { useCase, updateLineItems, logger } = build({ batchError: new Error('batch master down') });

    const result = await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(result.data.lineItems[0].Price).toBe(2);
    expect(sentProperties(updateLineItems)).toEqual([{ selected_warehouse_stock: 5 }]);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'batch master down' }));
    expect(result.audit.rounds[0].selectedWarehouseStock.batchExpiry.error).toEqual({ message: 'batch master down' });
    expect(result.audit.rounds[0].selectedWarehouseStock.error).toBeUndefined();
  });

  it('skips only the batch properties that are not writable, with an audit warning', async () => {
    const { useCase, updateLineItems, logger } = build({
      writable: new Set(['selected_warehouse_stock', 'lote_proximo_vencer']),
    });

    const result = await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(sentProperties(updateLineItems)).toEqual([{ selected_warehouse_stock: 5, lote_proximo_vencer: 'B1' }]);
    expect(result.audit.rounds[0].selectedWarehouseStock.batchExpiry.warnings.map((warning) => warning.property).sort())
      .toEqual(['dias_para_vencer', 'fecha_vencimiento_proxima', 'lotes_detalle']);
    expect(result.audit.rounds[0].selectedWarehouseStock.batchExpiry.warnings[0].code).toBe('batchPropertyNotWritable');
    expect(logger.warn).toHaveBeenCalled();
  });

  it('makes no batch S/4 call when none of the batch properties is writable', async () => {
    const { useCase, updateLineItems, selectedWarehouseBatchResolver } = build({
      writable: new Set(['selected_warehouse_stock']),
    });

    await useCase.execute(payload([line('1', '0001')]), CONTEXT);

    expect(selectedWarehouseBatchResolver.resolveBatchRows).not.toHaveBeenCalled();
    expect(sentProperties(updateLineItems)).toEqual([{ selected_warehouse_stock: 5 }]);
  });
});
