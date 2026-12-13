import { jest } from '@jest/globals';
import S4SelectedWarehouseStockAdapter from '../../../src/infrastructure/sap/products/S4SelectedWarehouseStockAdapter.js';
import {
  buildSelectedWarehouseStockIndex,
  buildSelectedWarehouseStockKey,
} from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

function row(overrides = {}) {
  return {
    Material: 'M1',
    Plant: 'P1',
    StorageLocation: '0001',
    Batch: '',
    InventorySpecialStockType: '',
    InventoryStockType: '01',
    MatlWrhsStkQtyInMatlBaseUnit: '5',
    ...overrides,
  };
}

const key = (material, plant, storageLocation) => buildSelectedWarehouseStockKey({
  material, plant, storageLocation,
});

describe('buildSelectedWarehouseStockIndex', () => {
  it('sums batches of the same material and storage location', () => {
    const index = buildSelectedWarehouseStockIndex([
      row({ Batch: 'A', MatlWrhsStkQtyInMatlBaseUnit: '5' }),
      row({ Batch: 'B', MatlWrhsStkQtyInMatlBaseUnit: '2.5' }),
    ]);

    expect(index.get(key('M1', 'P1', '0001'))).toBe(7.5);
  });

  it('keeps storage locations and plants apart', () => {
    const index = buildSelectedWarehouseStockIndex([
      row({ StorageLocation: '0001', MatlWrhsStkQtyInMatlBaseUnit: '1' }),
      row({ StorageLocation: '0002', MatlWrhsStkQtyInMatlBaseUnit: '2' }),
      row({ Plant: 'P2', StorageLocation: '0001', MatlWrhsStkQtyInMatlBaseUnit: '4' }),
    ]);

    expect(index.get(key('M1', 'P1', '0001'))).toBe(1);
    expect(index.get(key('M1', 'P1', '0002'))).toBe(2);
    expect(index.get(key('M1', 'P2', '0001'))).toBe(4);
  });

  it('discards special stock and non unrestricted-use stock types, like the product-level stock', () => {
    const index = buildSelectedWarehouseStockIndex([
      row({ MatlWrhsStkQtyInMatlBaseUnit: '10' }),
      row({ InventorySpecialStockType: 'K', MatlWrhsStkQtyInMatlBaseUnit: '100' }),
      row({ InventoryStockType: '02', MatlWrhsStkQtyInMatlBaseUnit: '200' }),
    ]);

    expect(index.get(key('M1', 'P1', '0001'))).toBe(10);
  });
});

describe('S4SelectedWarehouseStockAdapter', () => {
  function build(rows = []) {
    const fetchStockRows = jest.fn(async () => rows);
    const resolverFactory = jest.fn(() => ({ fetchStockRows }));

    return {
      fetchStockRows,
      resolverFactory,
      adapter: new S4SelectedWarehouseStockAdapter({ resolverFactory }),
    };
  }

  it('makes one S/4 read per plant covering every selected storage location and material', async () => {
    const { adapter, fetchStockRows, resolverFactory } = build([
      row({ Material: 'M1', StorageLocation: '0001', MatlWrhsStkQtyInMatlBaseUnit: '3' }),
      row({ Material: 'M2', StorageLocation: '0002', MatlWrhsStkQtyInMatlBaseUnit: '8' }),
    ]);

    const stock = await adapter.resolveStock({
      sapConfig: { tenantKey: 't' },
      plants: ['P1'],
      storageLocations: ['0001', '0002', '0001'],
      itemCodes: ['M1', 'M2', 'M1'],
    });

    expect(resolverFactory).toHaveBeenCalledWith({ tenantKey: 't' });
    expect(fetchStockRows).toHaveBeenCalledTimes(1);
    expect(fetchStockRows).toHaveBeenCalledWith([
      { plant: 'P1', storageLocations: ['0001', '0002'], materials: ['M1', 'M2'] },
    ]);
    expect(stock.get(key('M1', 'P1', '0001'))).toBe(3);
    expect(stock.get(key('M2', 'P1', '0002'))).toBe(8);
  });

  it('issues one target per plant in the same fetch call', async () => {
    const { adapter, fetchStockRows } = build();

    await adapter.resolveStock({
      sapConfig: {}, plants: ['P1', 'P2'], storageLocations: ['0001'], itemCodes: ['M1'],
    });

    expect(fetchStockRows).toHaveBeenCalledTimes(1);
    expect(fetchStockRows.mock.calls[0][0]).toEqual([
      { plant: 'P1', storageLocations: ['0001'], materials: ['M1'] },
      { plant: 'P2', storageLocations: ['0001'], materials: ['M1'] },
    ]);
  });

  it('makes no S/4 call when there is nothing to look up', async () => {
    const { adapter, fetchStockRows, resolverFactory } = build();

    for (const args of [
      { plants: [], storageLocations: ['0001'], itemCodes: ['M1'] },
      { plants: ['P1'], storageLocations: [], itemCodes: ['M1'] },
      { plants: ['P1'], storageLocations: ['0001'], itemCodes: [] },
    ]) {
      const stock = await adapter.resolveStock({ sapConfig: {}, ...args });
      expect(stock.size).toBe(0);
    }

    expect(resolverFactory).not.toHaveBeenCalled();
    expect(fetchStockRows).not.toHaveBeenCalled();
  });

  it('propagates S/4 errors so the caller decides how to degrade', async () => {
    const adapter = new S4SelectedWarehouseStockAdapter({
      resolverFactory: () => ({ fetchStockRows: async () => { throw new Error('S4 down'); } }),
    });

    await expect(adapter.resolveStock({
      sapConfig: {}, plants: ['P1'], storageLocations: ['0001'], itemCodes: ['M1'],
    })).rejects.toThrow('S4 down');
  });
});
