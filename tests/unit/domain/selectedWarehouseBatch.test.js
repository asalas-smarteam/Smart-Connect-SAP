import {
  createSelectedWarehouseBatchLookup,
  normalizeSelectedWarehouseBatchConfig,
  listSelectedWarehouseBatchPropertyNames,
} from '../../../src/domain/batches/selected-warehouse-batch.service.js';
import { projectSelectedWarehouseBatchProperties } from '../../../src/domain/batches/projections/line-item-properties.projection.js';
import { normalizeSelectedWarehouseStockConfig } from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

const NOW = new Date('2026-12-14T10:00:00.000Z');

const DEFAULT_PROPERTIES = {
  nextBatch: 'lote_proximo_vencer',
  nextExpiryDate: 'fecha_vencimiento_proxima',
  daysToExpiry: 'dias_para_vencer',
  batchDetail: 'lotes_detalle',
};

function stockRow(overrides = {}) {
  return {
    Material: 'M1',
    Plant: 'P1',
    StorageLocation: '0001',
    Batch: 'B1',
    InventorySpecialStockType: '',
    InventoryStockType: '01',
    MatlWrhsStkQtyInMatlBaseUnit: '5',
    ...overrides,
  };
}

const batchRow = (batch, expiration, material = 'M1') => ({
  Material: material,
  Batch: batch,
  BatchIdentifyingPlant: '',
  ShelfLifeExpirationDate: expiration,
  ManufactureDate: null,
});

describe('normalizeSelectedWarehouseBatchConfig', () => {
  it('is off unless isActive is the boolean true', () => {
    for (const raw of [undefined, null, 'x', [], {}, { isActive: false }, { isActive: 'true' }, { isActive: 1 }]) {
      expect(normalizeSelectedWarehouseBatchConfig(raw)).toBeNull();
    }
  });

  it('applies the batch expiry defaults and the default property names', () => {
    expect(normalizeSelectedWarehouseBatchConfig({ isActive: true })).toEqual({
      isActive: true,
      stockTypes: ['01'],
      horizonDays: 90,
      includeExpired: false,
      properties: DEFAULT_PROPERTIES,
    });
  });

  it('keeps valid overrides and ignores invalid ones', () => {
    const config = normalizeSelectedWarehouseBatchConfig({
      isActive: true,
      stockTypes: ['01', ' 02 ', ''],
      horizonDays: 30,
      includeExpired: true,
      properties: { nextBatch: ' my_batch ', daysToExpiry: '', batchDetail: 7 },
    });

    expect(config.stockTypes).toEqual(['01', '02']);
    expect(config.horizonDays).toBe(30);
    expect(config.includeExpired).toBe(true);
    expect(config.properties).toEqual({ ...DEFAULT_PROPERTIES, nextBatch: 'my_batch' });
    expect(normalizeSelectedWarehouseBatchConfig({ isActive: true, includeExpired: 'true', horizonDays: -1 }))
      .toEqual(expect.objectContaining({ includeExpired: false, horizonDays: 90 }));
  });
});

describe('listSelectedWarehouseBatchPropertyNames', () => {
  it('lists the four configured property names', () => {
    const config = normalizeSelectedWarehouseBatchConfig({ isActive: true });

    expect(listSelectedWarehouseBatchPropertyNames(config)).toEqual([
      'lote_proximo_vencer', 'fecha_vencimiento_proxima', 'dias_para_vencer', 'lotes_detalle',
    ]);
  });
});

describe('normalizeSelectedWarehouseStockConfig batchExpiry block', () => {
  const VALID = {
    isActive: true,
    selectedWarehouseProperty: 'selected_warehouse',
    stockProperty: 'selected_warehouse_stock',
  };

  it('is omitted when absent or not active, so the stock config keeps its previous shape', () => {
    expect(normalizeSelectedWarehouseStockConfig(VALID)).not.toHaveProperty('batchExpiry');
    expect(normalizeSelectedWarehouseStockConfig({ ...VALID, batchExpiry: { isActive: false } }))
      .not.toHaveProperty('batchExpiry');
  });

  it('is normalized when active', () => {
    const config = normalizeSelectedWarehouseStockConfig({ ...VALID, batchExpiry: { isActive: true, horizonDays: 30 } });

    expect(config.batchExpiry).toEqual(expect.objectContaining({
      isActive: true, horizonDays: 30, properties: DEFAULT_PROPERTIES,
    }));
  });
});

describe('createSelectedWarehouseBatchLookup', () => {
  const config = normalizeSelectedWarehouseBatchConfig({ isActive: true, horizonDays: 30 });

  it('lists only the batches with stock in the selected storage location', () => {
    const lookup = createSelectedWarehouseBatchLookup({
      stockRows: [
        stockRow({ Batch: 'B1', StorageLocation: '0001' }),
        stockRow({ Batch: 'B2', StorageLocation: '0002' }),
      ],
      batchRows: [batchRow('B1', '2027-01-10T00:00:00.000Z'), batchRow('B2', '2027-02-10T00:00:00.000Z')],
      plants: ['P1'],
      config,
      now: NOW,
    });

    expect(lookup('M1', '0001').map((batch) => batch.batch)).toEqual(['B1']);
    expect(lookup('M1', '0002').map((batch) => batch.batch)).toEqual(['B2']);
    expect(lookup('M1', '0003')).toEqual([]);
    expect(lookup('M9', '0001')).toEqual([]);
  });

  it('spans several plants and joins the dates by material and batch (not by plant)', () => {
    const lookup = createSelectedWarehouseBatchLookup({
      stockRows: [
        stockRow({ Plant: 'P1', Batch: 'B1' }),
        stockRow({ Plant: 'P2', Batch: 'B2' }),
        stockRow({ Plant: 'P3', Batch: 'B3' }),
      ],
      batchRows: [batchRow('B1', '2027-01-10T00:00:00.000Z'), batchRow('B2', '2027-03-10T00:00:00.000Z')],
      plants: ['p1', 'P2'],
      config,
      now: NOW,
    });

    const batches = lookup('M1', '0001');

    expect(batches.map((batch) => batch.batch)).toEqual(['B1', 'B2']);
    expect(batches[0].expirationDate).toEqual(new Date('2027-01-10T00:00:00.000Z'));
  });

  it('discards special stock and stock types outside the configured ones', () => {
    const lookup = createSelectedWarehouseBatchLookup({
      stockRows: [
        stockRow({ Batch: 'B1' }),
        stockRow({ Batch: 'B2', InventorySpecialStockType: 'K' }),
        stockRow({ Batch: 'B3', InventoryStockType: '02' }),
      ],
      batchRows: [],
      plants: ['P1'],
      config,
      now: NOW,
    });

    expect(lookup('M1', '0001').map((batch) => batch.batch)).toEqual(['B1']);
  });
});

describe('projectSelectedWarehouseBatchProperties', () => {
  const config = normalizeSelectedWarehouseBatchConfig({ isActive: true, horizonDays: 30 });
  const lookup = (stockRows, batchRows) => createSelectedWarehouseBatchLookup({
    stockRows, batchRows, plants: ['P1'], config, now: NOW,
  });

  it('writes empty strings (never 0) when there are no batches with stock', () => {
    expect(projectSelectedWarehouseBatchProperties({ batches: [], config })).toEqual({
      lote_proximo_vencer: '',
      fecha_vencimiento_proxima: '',
      dias_para_vencer: '',
      lotes_detalle: '',
    });
  });

  it('projects the nearest future expiry, its days and the detail of the selected warehouse', () => {
    const batches = lookup(
      [
        stockRow({ Batch: 'OLD', MatlWrhsStkQtyInMatlBaseUnit: '1' }),
        stockRow({ Batch: 'NEAR', MatlWrhsStkQtyInMatlBaseUnit: '2' }),
        stockRow({ Batch: 'FAR', MatlWrhsStkQtyInMatlBaseUnit: '3' }),
      ],
      [
        batchRow('OLD', '2025-01-01T00:00:00.000Z'),
        batchRow('NEAR', '2026-12-24T00:00:00.000Z'),
        batchRow('FAR', '2027-06-01T00:00:00.000Z'),
      ]
    )('M1', '0001');

    const properties = projectSelectedWarehouseBatchProperties({ batches, config });

    expect(properties.lote_proximo_vencer).toBe('NEAR');
    expect(properties.fecha_vencimiento_proxima).toBe('2026-12-24');
    expect(properties.dias_para_vencer).toBe(10);
    expect(properties.lotes_detalle).toBe([
      'NEAR · vence 2026-12-24 · 2.000 · P1/0001',
      'FAR · vence 2027-06-01 · 3.000 · P1/0001',
    ].join('\n'));
  });

  it('lists expired batches in the detail only when includeExpired is true', () => {
    const batches = lookup(
      [stockRow({ Batch: 'OLD' }), stockRow({ Batch: 'NEXT' })],
      [batchRow('OLD', '2025-01-01T00:00:00.000Z'), batchRow('NEXT', '2027-01-01T00:00:00.000Z')]
    )('M1', '0001');
    const withExpired = normalizeSelectedWarehouseBatchConfig({ isActive: true, includeExpired: true });

    expect(projectSelectedWarehouseBatchProperties({ batches, config }).lotes_detalle).not.toContain('VENCIDO');
    expect(projectSelectedWarehouseBatchProperties({ batches, config: withExpired }).lotes_detalle)
      .toContain('OLD · VENCIDO 2025-01-01');
  });

  it('writes empty scalars when every batch is already expired', () => {
    const batches = lookup([stockRow({ Batch: 'OLD' })], [batchRow('OLD', '2025-01-01T00:00:00.000Z')])('M1', '0001');

    expect(projectSelectedWarehouseBatchProperties({ batches, config })).toEqual({
      lote_proximo_vencer: '',
      fecha_vencimiento_proxima: '',
      dias_para_vencer: '',
      lotes_detalle: '',
    });
  });

  it('uses the configured property names', () => {
    const custom = normalizeSelectedWarehouseBatchConfig({
      isActive: true, properties: { nextBatch: 'b', nextExpiryDate: 'd', daysToExpiry: 'n', batchDetail: 'x' },
    });

    expect(Object.keys(projectSelectedWarehouseBatchProperties({ batches: [], config: custom })).sort())
      .toEqual(['b', 'd', 'n', 'x']);
  });
});
