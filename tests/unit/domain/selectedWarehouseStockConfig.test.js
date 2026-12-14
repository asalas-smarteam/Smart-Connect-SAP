import {
  SELECTED_WAREHOUSE_STOCK_CONFIG_KEY,
  normalizeSelectedWarehouseStockConfig,
  resolvePlantsForSalesOrganization,
} from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

const VALID = {
  isActive: true,
  selectedWarehouseProperty: 'selected_warehouse',
  stockProperty: 'selected_warehouse_stock',
};

describe('SELECTED_WAREHOUSE_STOCK_CONFIG_KEY', () => {
  it('is the documented Configurations key', () => {
    expect(SELECTED_WAREHOUSE_STOCK_CONFIG_KEY).toBe('s4SelectedWarehouseStock');
  });
});

describe('normalizeSelectedWarehouseStockConfig', () => {
  it('returns null when the config is missing or not an object', () => {
    expect(normalizeSelectedWarehouseStockConfig(null)).toBeNull();
    expect(normalizeSelectedWarehouseStockConfig(undefined)).toBeNull();
    expect(normalizeSelectedWarehouseStockConfig('x')).toBeNull();
    expect(normalizeSelectedWarehouseStockConfig([VALID])).toBeNull();
  });

  it('is opt-in: only a strict boolean true activates the feature', () => {
    for (const isActive of [false, undefined, 'true', 1, 'yes', null]) {
      expect(normalizeSelectedWarehouseStockConfig({ ...VALID, isActive })).toBeNull();
    }
  });

  it('returns null when a property name is missing or blank', () => {
    expect(normalizeSelectedWarehouseStockConfig({ ...VALID, selectedWarehouseProperty: '' })).toBeNull();
    expect(normalizeSelectedWarehouseStockConfig({ ...VALID, stockProperty: '  ' })).toBeNull();
    expect(normalizeSelectedWarehouseStockConfig({ isActive: true })).toBeNull();
  });

  it('normalizes a valid config without a plant map', () => {
    expect(normalizeSelectedWarehouseStockConfig(VALID)).toEqual({
      isActive: true,
      selectedWarehouseProperty: 'selected_warehouse',
      stockProperty: 'selected_warehouse_stock',
      plantBySalesOrganization: {},
    });
  });

  it('keeps property names untouched (only trims) and uppercases map codes', () => {
    const config = normalizeSelectedWarehouseStockConfig({
      ...VALID,
      selectedWarehouseProperty: ' Selected_Warehouse ',
      plantBySalesOrganization: { abcd: 'wxyz', EFGH: [' mq01 ', 'mq02', '', 7] },
    });

    expect(config.selectedWarehouseProperty).toBe('Selected_Warehouse');
    expect(config.plantBySalesOrganization).toEqual({
      ABCD: ['WXYZ'],
      EFGH: ['MQ01', 'MQ02'],
    });
  });

  it('ignores a malformed plant map and map entries with no valid plant', () => {
    expect(normalizeSelectedWarehouseStockConfig({ ...VALID, plantBySalesOrganization: 'x' })
      .plantBySalesOrganization).toEqual({});
    expect(normalizeSelectedWarehouseStockConfig({
      ...VALID,
      plantBySalesOrganization: { AAAA: '', BBBB: [], CCCC: null, DDDD: 'P1' },
    }).plantBySalesOrganization).toEqual({ DDDD: ['P1'] });
  });
});

describe('resolvePlantsForSalesOrganization', () => {
  const config = normalizeSelectedWarehouseStockConfig({
    ...VALID,
    plantBySalesOrganization: { AAAA: 'P1', BBBB: ['P2', 'P3'] },
  });

  it('uses the identity mapping by default', () => {
    expect(resolvePlantsForSalesOrganization(config, 'zzzz')).toEqual(['ZZZZ']);
  });

  it('uses the configured map, string or list, case-insensitively', () => {
    expect(resolvePlantsForSalesOrganization(config, 'aaaa')).toEqual(['P1']);
    expect(resolvePlantsForSalesOrganization(config, 'BBBB')).toEqual(['P2', 'P3']);
  });

  it('returns an empty list when the sales organization is missing', () => {
    expect(resolvePlantsForSalesOrganization(config, null)).toEqual([]);
    expect(resolvePlantsForSalesOrganization(config, '  ')).toEqual([]);
  });
});
