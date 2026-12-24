import {
  normalizeAutoStockConfig,
  createAutoStockLookup,
  formatAutoStockQuantity,
} from '../../../src/domain/warehouses/auto-stock.service.js';
import { normalizeSelectedWarehouseStockConfig } from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

const NOW = new Date('2026-12-14T10:00:00.000Z');

const row = (overrides = {}) => ({
  Material: 'MAT1',
  Plant: 'P100',
  StorageLocation: 'W01',
  Batch: 'B-001',
  InventorySpecialStockType: '',
  InventoryStockType: '01',
  MatlWrhsStkQtyInMatlBaseUnit: '10',
  ...overrides,
});

const master = (batch, date, material = 'MAT1') => ({
  Material: material, Batch: batch, ShelfLifeExpirationDate: date,
});

const lookupFor = (stockRows, batchRows = [], options = {}) => createAutoStockLookup({
  stockRows, batchRows, plant: 'p100', now: NOW, ...options,
})('MAT1');

describe('normalizeAutoStockConfig', () => {
  it('is off unless isActive is the boolean true', () => {
    expect(normalizeAutoStockConfig(undefined)).toBeNull();
    expect(normalizeAutoStockConfig({})).toBeNull();
    expect(normalizeAutoStockConfig({ isActive: 'true' })).toBeNull();
    expect(normalizeAutoStockConfig({ isActive: 1 })).toBeNull();
    expect(normalizeAutoStockConfig([{ isActive: true }])).toBeNull();
  });

  it('applies the defaults', () => {
    expect(normalizeAutoStockConfig({ isActive: true })).toEqual({
      isActive: true,
      totalProperty: 'stock_total',
      batchDetailProperty: 'lotes_detalle',
      includeExpired: false,
      batchFilterByPlant: {},
    });
  });

  it('trims names, requires the boolean true for includeExpired and normalizes the batch filter', () => {
    expect(normalizeAutoStockConfig({
      isActive: true,
      totalProperty: ' total_x ',
      batchDetailProperty: ' detail_x ',
      includeExpired: 'true',
      batchFilterByPlant: {
        ' p100 ': { include: [' b-001 ', 'B-001', 7, ''], exclude: ['b-002'] },
        P200: { include: [] },
        P300: 'nope',
        '': { include: ['B'] },
      },
    })).toEqual({
      isActive: true,
      totalProperty: 'total_x',
      batchDetailProperty: 'detail_x',
      includeExpired: false,
      batchFilterByPlant: { P100: { include: ['B-001'], exclude: ['B-002'] } },
    });
  });
});

describe('normalizeSelectedWarehouseStockConfig with autoStock', () => {
  it('keeps returning null without the selection properties when autoStock is absent or off', () => {
    expect(normalizeSelectedWarehouseStockConfig({ isActive: true })).toBeNull();
    expect(normalizeSelectedWarehouseStockConfig({ isActive: true, autoStock: { isActive: false } })).toBeNull();
    expect(normalizeSelectedWarehouseStockConfig({ isActive: true, autoStock: { isActive: 'true' } })).toBeNull();
  });

  it('does not add autoStock to a legacy config', () => {
    const config = normalizeSelectedWarehouseStockConfig({
      isActive: true, selectedWarehouseProperty: 'sel', stockProperty: 'stk',
    });

    expect(config).not.toHaveProperty('autoStock');
  });

  it('makes the selection properties optional only when autoStock is active', () => {
    const config = normalizeSelectedWarehouseStockConfig({
      isActive: true,
      autoStock: { isActive: true, totalProperty: 'stock_total' },
      allowedWarehousesByPlant: { p100: ['W01'] },
    });

    expect(config.autoStock).toEqual(expect.objectContaining({ totalProperty: 'stock_total' }));
    expect(config.allowedWarehousesByPlant).toEqual({ P100: ['W01'] });
  });

  it('stays off when the top level isActive is not the boolean true', () => {
    expect(normalizeSelectedWarehouseStockConfig({ isActive: false, autoStock: { isActive: true } })).toBeNull();
  });
});

describe('formatAutoStockQuantity', () => {
  it('uses comma thousands and up to three trimmed decimals', () => {
    expect(formatAutoStockQuantity(26000)).toBe('26,000');
    expect(formatAutoStockQuantity(12.5)).toBe('12.5');
    expect(formatAutoStockQuantity(1234.567)).toBe('1,234.567');
    expect(formatAutoStockQuantity(0.1 + 0.2)).toBe('0.3');
    expect(formatAutoStockQuantity(7)).toBe('7');
  });
});

describe('createAutoStockLookup', () => {
  it('control case: only the allowed warehouse counts', () => {
    const result = lookupFor(
      [
        row({ StorageLocation: 'W01', MatlWrhsStkQtyInMatlBaseUnit: '26000' }),
        row({ StorageLocation: 'W02', Batch: 'B-002', MatlWrhsStkQtyInMatlBaseUnit: '475' }),
      ],
      [master('B-001', '2028-12-01T00:00:00.000Z'), master('B-002', '2028-12-01T00:00:00.000Z')],
      { allowedWarehouses: ['W01'] }
    );

    expect(result).toEqual({
      total: 26000,
      detail: 'P100 - W01 - B-001 - vence 2028-12-01 - 26,000',
    });
  });

  it('counts every location when the plant has no allowlist, including a blank one', () => {
    const result = lookupFor([
      row({ StorageLocation: 'W01', Batch: '' }),
      row({ StorageLocation: 'W02', Batch: '' }),
      row({ StorageLocation: '', Batch: '' }),
    ]);

    expect(result).toEqual({ total: 30, detail: '' });
  });

  it('excludes a blank storage location when the plant has an allowlist', () => {
    const result = lookupFor(
      [row({ StorageLocation: '', Batch: '' }), row({ StorageLocation: 'W01', Batch: '' })],
      [],
      { allowedWarehouses: ['W01'] }
    );

    expect(result.total).toBe(10);
  });

  it('counts only unrestricted-use stock, never special stock, and ignores zero and negative quantities', () => {
    const result = lookupFor([
      row({ Batch: '' }),
      row({ Batch: '', InventoryStockType: '02', MatlWrhsStkQtyInMatlBaseUnit: '100' }),
      row({ Batch: '', InventoryStockType: '07', MatlWrhsStkQtyInMatlBaseUnit: '100' }),
      row({ Batch: '', InventorySpecialStockType: 'K', MatlWrhsStkQtyInMatlBaseUnit: '100' }),
      row({ Batch: '', MatlWrhsStkQtyInMatlBaseUnit: '-4' }),
      row({ Batch: '', MatlWrhsStkQtyInMatlBaseUnit: '0' }),
    ]);

    expect(result).toEqual({ total: 10, detail: '' });
  });

  it('ignores rows of other plants and other materials', () => {
    const result = lookupFor([
      row({ Batch: '', Plant: 'P200', MatlWrhsStkQtyInMatlBaseUnit: '99' }),
      row({ Batch: '', Material: 'MAT2', MatlWrhsStkQtyInMatlBaseUnit: '99' }),
      row({ Batch: '' }),
    ]);

    expect(result.total).toBe(10);
  });

  it('applies an include batch filter to the total and the detail, case-insensitively', () => {
    const result = lookupFor(
      [row({ Batch: 'b-001' }), row({ Batch: 'B-002', MatlWrhsStkQtyInMatlBaseUnit: '5' })],
      [],
      { batchFilter: { include: ['B-001'] } }
    );

    expect(result).toEqual({ total: 10, detail: 'P100 - W01 - b-001 - sin fecha - 10' });
  });

  it('applies an exclude batch filter and lets include win before exclude is applied', () => {
    const rows = [
      row({ Batch: 'B-001' }),
      row({ Batch: 'B-002', MatlWrhsStkQtyInMatlBaseUnit: '5' }),
      row({ Batch: 'B-003', MatlWrhsStkQtyInMatlBaseUnit: '1' }),
    ];

    expect(lookupFor(rows, [], { batchFilter: { exclude: ['b-002'] } }).total).toBe(11);
    expect(lookupFor(rows, [], { batchFilter: { include: ['B-001', 'B-002'], exclude: ['B-002'] } }).total).toBe(10);
  });

  it('does not apply the batch filter to rows without a batch', () => {
    const result = lookupFor(
      [row({ Batch: '' }), row({ Batch: 'B-001', MatlWrhsStkQtyInMatlBaseUnit: '5' })],
      [],
      { batchFilter: { include: ['B-999'] } }
    );

    expect(result).toEqual({ total: 10, detail: '' });
  });

  it('orders the detail by earliest expiry, undated batches last, then warehouse and batch', () => {
    const result = lookupFor(
      [
        row({ Batch: 'B-NODATE', StorageLocation: 'W01' }),
        row({ Batch: 'B-LATE', StorageLocation: 'W01' }),
        row({ Batch: 'B-EARLY', StorageLocation: 'W02' }),
        row({ Batch: 'B-TIE', StorageLocation: 'W02' }),
        row({ Batch: 'B-TIE', StorageLocation: 'W01' }),
      ],
      [
        master('B-LATE', '2029-01-01T00:00:00.000Z'),
        master('B-EARLY', '2027-01-01T00:00:00.000Z'),
        master('B-TIE', '2027-01-01T00:00:00.000Z'),
      ]
    );

    expect(result.detail.split('\n')).toEqual([
      'P100 - W01 - B-TIE - vence 2027-01-01 - 10',
      'P100 - W02 - B-EARLY - vence 2027-01-01 - 10',
      'P100 - W02 - B-TIE - vence 2027-01-01 - 10',
      'P100 - W01 - B-LATE - vence 2029-01-01 - 10',
      'P100 - W01 - B-NODATE - sin fecha - 10',
    ]);
    expect(result.total).toBe(50);
  });

  it('sums rows of the same warehouse and batch into one line', () => {
    const result = lookupFor([
      row({ MatlWrhsStkQtyInMatlBaseUnit: '1234.5' }),
      row({ MatlWrhsStkQtyInMatlBaseUnit: '0.067' }),
    ]);

    expect(result).toEqual({ total: 1234.567, detail: 'P100 - W01 - B-001 - sin fecha - 1,234.567' });
  });

  it('hides expired batches from the detail and the total by default', () => {
    const result = lookupFor(
      [row({ Batch: 'B-OLD', MatlWrhsStkQtyInMatlBaseUnit: '100' }), row({ Batch: 'B-NEW' })],
      [master('B-OLD', '2024-01-31T00:00:00.000Z'), master('B-NEW', '2027-01-31T00:00:00.000Z')]
    );

    expect(result).toEqual({ total: 10, detail: 'P100 - W01 - B-NEW - vence 2027-01-31 - 10' });
  });

  it('shows expired batches as VENCIDO and sums them with includeExpired', () => {
    const result = lookupFor(
      [row({ Batch: 'B-OLD', MatlWrhsStkQtyInMatlBaseUnit: '100' }), row({ Batch: 'B-NEW' })],
      [master('B-OLD', '2024-01-31T00:00:00.000Z'), master('B-NEW', '2027-01-31T00:00:00.000Z')],
      { includeExpired: true }
    );

    expect(result).toEqual({
      total: 110,
      detail: 'P100 - W01 - B-OLD - VENCIDO 2024-01-31 - 100\nP100 - W01 - B-NEW - vence 2027-01-31 - 10',
    });
  });

  it('treats a batch that expires today as not expired', () => {
    const result = lookupFor([row()], [master('B-001', '2026-12-14T00:00:00.000Z')]);

    expect(result.detail).toBe('P100 - W01 - B-001 - vence 2026-12-14 - 10');
  });

  it('returns zero and an empty detail when there is no stock', () => {
    expect(lookupFor([])).toEqual({ total: 0, detail: '' });
    expect(lookupFor([], [], { allowedWarehouses: ['W01'] })).toEqual({ total: 0, detail: '' });
  });

  it('rounds the total to three decimals', () => {
    const result = lookupFor([
      row({ Batch: '', MatlWrhsStkQtyInMatlBaseUnit: '0.1' }),
      row({ Batch: '', MatlWrhsStkQtyInMatlBaseUnit: '0.2' }),
    ]);

    expect(result.total).toBe(0.3);
  });
});
