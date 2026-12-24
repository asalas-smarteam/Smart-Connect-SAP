import { jest } from '@jest/globals';
import SyncS4LineItemPricesByPriceList from '../../../src/application/use-cases/SyncS4LineItemPricesByPriceList.js';
import { createSapCallRecorder } from '../../../src/infrastructure/sap/sapCallRecorder.js';
import { normalizeSelectedWarehouseStockConfig } from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

const candidate = (material, currency = 'USD') => ({
  conditionRecord: `rec-${material}`,
  conditionTable: '502',
  priceListType: 'ZC',
  material,
  conditionRateValue: 2,
  conditionCurrency: currency,
  conditionQuantity: 1,
  conditionQuantityUnit: 'EA',
  conditionIsDeleted: false,
});

const AUTO_CONFIG = normalizeSelectedWarehouseStockConfig({
  isActive: true,
  allowedWarehousesByPlant: { P100: ['W01'] },
  autoStock: { isActive: true },
});

const stockRow = (material, quantity) => ({
  Material: material,
  Plant: 'P100',
  StorageLocation: 'W01',
  Batch: '',
  InventorySpecialStockType: '',
  InventoryStockType: '01',
  MatlWrhsStkQtyInMatlBaseUnit: String(quantity),
});

const ROWS = {
  stockRows: [stockRow('MAT1', 10), stockRow('MAT2', 20)],
  batchRows: [],
};

function build({
  config = AUTO_CONFIG,
  candidates = [candidate('MAT1')],
  stockError = null,
  manualPrices = null,
  stockWriteError = null,
} = {}) {
  const updateLineItems = jest.fn(async ({ enrichedLineItems }) => {
    const stockOnly = enrichedLineItems.every((item) => item.warehouseStockProperties && item.keepPrice === true
      && item.Price === undefined);

    if (stockOnly && stockWriteError) {
      throw stockWriteError;
    }

    return { payload: {}, response: { results: enrichedLineItems.map((item) => ({ id: item.id })) } };
  });
  const resolveBatchRows = jest.fn(async () => {
    if (stockError) {
      throw stockError;
    }

    return ROWS;
  });
  const notifyLineItemPriceOutcome = jest.fn(async () => {});
  const updateDealAmount = jest.fn(async () => ({ payload: {}, response: {} }));
  const logger = { warn: jest.fn(), info: jest.fn() };
  const useCase = new SyncS4LineItemPricesByPriceList({
    credentialRepository: {
      resolveS4PriceListConfig: jest.fn(async () => ({
        conditionType: 'ZPR0',
        currencyProperty: 'cur',
        defaultPriceListType: 'ZA',
        defaultPriceListBySalesArea: {},
        ...(manualPrices ? { sapPriceProperty: 'sap_price' } : {}),
      })),
      resolveHubspotCredentials: jest.fn(async () => ({})),
      resolveSapCredentials: jest.fn(async () => ({ serviceLayerBaseUrl: 'https://sap' })),
    },
    createPriceListClient: () => ({
      fetchCustomerSalesAreas: async () => [{
        Customer: 'C1', SalesOrganization: 'P100', DistributionChannel: '01', Division: 'SC', PriceListType: 'ZC',
      }],
      fetchConditionCandidates: async ({ material }) => candidates.filter((item) => item.material === material),
    }),
    hubspotPriceClient: {
      getAccessToken: async () => 'token',
      updateLineItems,
      updateDealAmount,
      readLineItems: async () => ({ lineItems: manualPrices ?? [], failures: [] }),
    },
    buildErrorResponseSnapshot: (error) => ({ message: error.message }),
    buildWebhookSyncErrorEntry: (entry) => entry,
    buildLineItemPriceAudit: (trail) => trail,
    createSapCallRecorder,
    notifyLineItemPriceOutcome,
    dateProvider: () => new Date('2026-12-14T10:00:00.000Z'),
    logger,
    listWritableLineItemPropertyNames: async () => new Set(['stock_total', 'lotes_detalle', 'sap_price']),
    selectedWarehouseConfigRepository: { getConfig: jest.fn(async () => config) },
    selectedWarehouseStockResolver: { resolveStock: jest.fn(async () => new Map()) },
    selectedWarehouseBatchResolver: { resolveBatchRows },
  });

  return {
    useCase, updateLineItems, updateDealAmount, notifyLineItemPriceOutcome, resolveBatchRows, logger,
  };
}

const CONTEXT = { tenantModels: {}, tenant: {}, tenantKey: 'tenant-a' };

const payload = (lineItems, dealCurrency = null) => ({
  dealId: '77',
  customer: 'C1',
  salesOrganization: 'P100',
  distributionChannel: '01',
  ...(dealCurrency ? { dealCurrency } : {}),
  lineItems,
});

const line = (id, itemCode = 'MAT1') => ({ id, itemCode, quantity: 3 });

const STOCK_ONLY_FLAGS = {
  keepPrice: true, keepQuantity: true, omitDiscount: true,
};

describe('SyncS4LineItemPricesByPriceList auto stock on skipped lines', () => {
  it('writes the stock on an unpriced line and only the price fields on the priced one', async () => {
    const { useCase, updateLineItems, resolveBatchRows } = build();

    const result = await useCase.execute(payload([line('1'), line('2', 'MAT2')]), CONTEXT);

    expect(resolveBatchRows).toHaveBeenCalledTimes(1);
    expect(resolveBatchRows).toHaveBeenCalledWith(expect.objectContaining({ itemCodes: ['MAT1', 'MAT2'] }));
    expect(updateLineItems).toHaveBeenCalledTimes(2);

    const [priceCall, stockCall] = updateLineItems.mock.calls.map(([args]) => args.enrichedLineItems);

    expect(priceCall).toHaveLength(1);
    expect(priceCall[0]).toEqual(expect.objectContaining({
      id: '1', Price: 2, warehouseStockProperties: { stock_total: 10, lotes_detalle: '' },
    }));
    expect(stockCall).toEqual([{
      id: '2', ...STOCK_ONLY_FLAGS, warehouseStockProperties: { stock_total: 20, lotes_detalle: '' },
    }]);
    expect(result.data.lineItems.map((item) => item.id)).toEqual(['1']);
    expect(result.data.skippedLineItems.map((item) => item.id)).toEqual(['2']);
    expect(result.meta).toEqual(expect.objectContaining({ updatedCount: 1, skippedCount: 1 }));
  });

  it('writes the stock when no line of the deal has a price', async () => {
    const {
      useCase, updateLineItems, updateDealAmount, notifyLineItemPriceOutcome,
    } = build({ candidates: [] });

    await expect(useCase.execute(payload([line('1'), line('2', 'MAT2')]), CONTEXT))
      .rejects.toThrow('No line item prices could be resolved');

    expect(updateLineItems).toHaveBeenCalledTimes(1);
    expect(updateLineItems.mock.calls[0][0].enrichedLineItems).toEqual([
      { id: '1', ...STOCK_ONLY_FLAGS, warehouseStockProperties: { stock_total: 10, lotes_detalle: '' } },
      { id: '2', ...STOCK_ONLY_FLAGS, warehouseStockProperties: { stock_total: 20, lotes_detalle: '' } },
    ]);
    expect(updateDealAmount).not.toHaveBeenCalled();
    // Only the error path note, exactly as before.
    expect(notifyLineItemPriceOutcome).toHaveBeenCalledTimes(1);
  });

  it('writes the stock on a line skipped because the price currency differs from the deal currency', async () => {
    const { useCase, updateLineItems, updateDealAmount } = build({ candidates: [candidate('MAT1', 'DOP')] });

    await expect(useCase.execute(payload([line('1')], 'USD'), CONTEXT)).rejects.toThrow();

    expect(updateLineItems.mock.calls[0][0].enrichedLineItems).toEqual([
      { id: '1', ...STOCK_ONLY_FLAGS, warehouseStockProperties: { stock_total: 10, lotes_detalle: '' } },
    ]);
    expect(updateDealAmount).not.toHaveBeenCalled();
  });

  it('never carries price, quantity, currency or additional properties on a stock-only line', async () => {
    const { useCase, updateLineItems } = build({
      candidates: [candidate('MAT1')],
      manualPrices: [{ id: '2', properties: { price: '99.5', sap_price: '5' } }],
    });

    await useCase.execute(payload([line('1'), line('2', 'MAT2')]), CONTEXT);

    const stockLine = updateLineItems.mock.calls[1][0].enrichedLineItems[0];

    expect(Object.keys(stockLine).sort()).toEqual(
      ['id', 'keepPrice', 'keepQuantity', 'omitDiscount', 'warehouseStockProperties']
    );
  });

  it('does not change the price result when the stock write fails', async () => {
    const { useCase, updateDealAmount, logger } = build({ stockWriteError: new Error('HubSpot 500') });
    const healthy = build();

    const result = await useCase.execute(payload([line('1'), line('2', 'MAT2')]), CONTEXT);
    const reference = await healthy.useCase.execute(payload([line('1'), line('2', 'MAT2')]), CONTEXT);

    expect(result.data).toEqual(reference.data);
    expect(result.meta).toEqual(reference.meta);
    expect(updateDealAmount).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'HubSpot 500' }));
    expect(result.audit.rounds[0].selectedWarehouseStock.stockOnly.error).toEqual({ message: 'HubSpot 500' });
  });

  it('writes nothing on skipped lines when S/4 fails and keeps the price result', async () => {
    const { useCase, updateLineItems } = build({ stockError: new Error('S/4 down') });

    const result = await useCase.execute(payload([line('1'), line('2', 'MAT2')]), CONTEXT);

    expect(updateLineItems).toHaveBeenCalledTimes(1);
    expect(updateLineItems.mock.calls[0][0].enrichedLineItems[0].warehouseStockProperties).toBeUndefined();
    expect(result.data.lineItems).toHaveLength(1);
  });

  it('ignores lines without id or hs_sku', async () => {
    const { useCase, updateLineItems, resolveBatchRows } = build();

    await useCase.execute(
      payload([line('1'), { id: '3', quantity: 1 }, { itemCode: 'MAT2', quantity: 1 }]),
      CONTEXT
    );

    expect(resolveBatchRows).toHaveBeenCalledWith(expect.objectContaining({ itemCodes: ['MAT1'] }));
    expect(updateLineItems).toHaveBeenCalledTimes(1);
  });

  it('is identical to today when autoStock is off: no stock call and no extra write', async () => {
    const legacy = normalizeSelectedWarehouseStockConfig({
      isActive: true, selectedWarehouseProperty: 'selected_warehouse', stockProperty: 'selected_stock',
    });
    const { useCase, updateLineItems, resolveBatchRows } = build({ config: legacy });

    const result = await useCase.execute(payload([line('1'), line('2', 'MAT2')]), CONTEXT);

    expect(resolveBatchRows).not.toHaveBeenCalled();
    expect(updateLineItems).toHaveBeenCalledTimes(1);
    expect(updateLineItems.mock.calls[0][0].enrichedLineItems.map((item) => item.id)).toEqual(['1']);
    expect(result.audit.rounds[0].selectedWarehouseStock).toBeUndefined();
  });

  it('is identical to today without a stock config', async () => {
    const { useCase, updateLineItems, resolveBatchRows } = build({ config: null });

    await useCase.execute(payload([line('1'), line('2', 'MAT2')]), CONTEXT);

    expect(resolveBatchRows).not.toHaveBeenCalled();
    expect(updateLineItems).toHaveBeenCalledTimes(1);
  });
});
