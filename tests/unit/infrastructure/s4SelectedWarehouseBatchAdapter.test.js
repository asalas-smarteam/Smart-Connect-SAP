import { jest } from '@jest/globals';
import S4SelectedWarehouseBatchAdapter from '../../../src/infrastructure/sap/products/S4SelectedWarehouseBatchAdapter.js';

const stockRow = (overrides = {}) => ({
  Material: 'M1', Plant: 'P1', StorageLocation: '0001', Batch: 'B1', MatlWrhsStkQtyInMatlBaseUnit: '5', ...overrides,
});

function build({ stockRows = [], batchRows = [] } = {}) {
  const fetchAll = jest.fn(async ({ path }) => (path.includes('A_MatlStkInAcctMod') ? stockRows : batchRows));
  const transportFactory = jest.fn(() => ({ fetchAll }));

  return { fetchAll, transportFactory, adapter: new S4SelectedWarehouseBatchAdapter({ transportFactory }) };
}

const decoded = (call) => decodeURIComponent(call[0].query.$filter);

describe('S4SelectedWarehouseBatchAdapter', () => {
  it('makes one stock read and one batch master read for the batch managed materials', async () => {
    const { adapter, fetchAll, transportFactory } = build({
      stockRows: [stockRow({ Material: 'M1', Batch: 'B1' }), stockRow({ Material: 'M2', Batch: '' })],
      batchRows: [{ Material: 'M1', Batch: 'B1', ShelfLifeExpirationDate: '2027-01-01T00:00:00.000Z' }],
    });

    const result = await adapter.resolveBatchRows({
      sapConfig: { tenantKey: 't' }, plants: ['p1'], storageLocations: ['0001', '0001'], itemCodes: ['M1', 'M2', 'M1'],
    });

    expect(transportFactory).toHaveBeenCalledTimes(1);
    expect(transportFactory).toHaveBeenCalledWith({ tenantKey: 't' });
    expect(fetchAll).toHaveBeenCalledTimes(2);
    expect(fetchAll.mock.calls[0][0].path).toBe('/API_MATERIAL_STOCK_SRV/A_MatlStkInAcctMod');
    expect(decoded(fetchAll.mock.calls[0])).toContain("Plant eq 'P1'");
    // Only the material that has a batch in stock is looked up in the batch master.
    expect(fetchAll.mock.calls[1][0].path).toBe('/API_BATCH_SRV/Batch');
    expect(decoded(fetchAll.mock.calls[1])).toBe("Material eq 'M1'");
    expect(fetchAll.mock.calls[1][0].query.$select).toContain('ShelfLifeExpirationDate');
    expect(result.stockRows).toHaveLength(2);
    expect(result.batchRows).toEqual([
      { Material: 'M1', Batch: 'B1', ShelfLifeExpirationDate: '2027-01-01T00:00:00.000Z' },
    ]);
  });

  it('chunks the batch master read by material, never one call per line', async () => {
    const materials = Array.from({ length: 45 }, (_, index) => `M${index}`);
    const { adapter, fetchAll } = build({
      stockRows: materials.map((material) => stockRow({ Material: material })),
    });

    await adapter.resolveBatchRows({
      sapConfig: {}, plants: ['P1'], storageLocations: ['0001'], itemCodes: materials,
    });

    const batchCalls = fetchAll.mock.calls.filter(([request]) => request.path === '/API_BATCH_SRV/Batch');

    expect(batchCalls).toHaveLength(3);
  });

  it('skips the batch master read when no stock row carries a batch', async () => {
    const { adapter, fetchAll } = build({ stockRows: [stockRow({ Batch: '' })] });

    const result = await adapter.resolveBatchRows({
      sapConfig: {}, plants: ['P1'], storageLocations: ['0001'], itemCodes: ['M1'],
    });

    expect(fetchAll).toHaveBeenCalledTimes(1);
    expect(result.batchRows).toEqual([]);
  });

  it('makes no S/4 call when there is nothing to look up', async () => {
    const { adapter, fetchAll, transportFactory } = build();

    for (const args of [
      { plants: [], storageLocations: ['0001'], itemCodes: ['M1'] },
      { plants: ['P1'], storageLocations: [], itemCodes: ['M1'] },
      { plants: ['P1'], storageLocations: ['0001'], itemCodes: [] },
    ]) {
      expect(await adapter.resolveBatchRows({ sapConfig: {}, ...args })).toEqual({ stockRows: [], batchRows: [] });
    }

    expect(transportFactory).not.toHaveBeenCalled();
    expect(fetchAll).not.toHaveBeenCalled();
  });

  it('propagates S/4 errors so the caller decides how to degrade', async () => {
    const adapter = new S4SelectedWarehouseBatchAdapter({
      transportFactory: () => ({ fetchAll: async () => { throw new Error('S4 down'); } }),
    });

    await expect(adapter.resolveBatchRows({
      sapConfig: {}, plants: ['P1'], storageLocations: ['0001'], itemCodes: ['M1'],
    })).rejects.toThrow('S4 down');
  });
});
