import {
  B1_SELECTED_WAREHOUSE_STOCK_CONFIG_KEY,
  B1_SELECTED_WAREHOUSE_STOCK_WARNING_CODES,
  B1_SELECTED_WAREHOUSE_PROPERTY_NAME_PATTERN,
} from '../../../src/domain/warehouses/b1-selected-warehouse-stock.constants.js';
import {
  normalizeB1SelectedWarehouseStockConfig,
  findB1WarehouseInStock,
} from '../../../src/domain/warehouses/b1-selected-warehouse-stock.service.js';

const OFF = { isActive: false };

describe('selected warehouse stock constants', () => {
  it('exposes the config key and the warning codes', () => {
    expect(B1_SELECTED_WAREHOUSE_STOCK_CONFIG_KEY).toBe('selectedWarehouseStock');
    expect(B1_SELECTED_WAREHOUSE_STOCK_WARNING_CODES).toEqual({
      FAILED: 'selected_warehouse_stock_failed',
      NOT_IN_ITEM: 'selected_warehouse_not_in_item',
    });
    expect(B1_SELECTED_WAREHOUSE_PROPERTY_NAME_PATTERN.test('bodega_seleccionada')).toBe(true);
  });
});

describe('normalizeB1SelectedWarehouseStockConfig', () => {
  const valid = {
    isActive: true,
    selectedWarehouseProperty: 'bodega_seleccionada',
    stockProperty: 'stock',
  };

  it('returns the normalized config when active and valid', () => {
    expect(normalizeB1SelectedWarehouseStockConfig(valid)).toEqual({
      isActive: true,
      selectedWarehouseProperty: 'bodega_seleccionada',
      stockProperty: 'stock',
    });
  });

  it('is off for a placeholder property name', () => {
    expect(
      normalizeB1SelectedWarehouseStockConfig({
        isActive: true,
        selectedWarehouseProperty: 'REPLACE_ME',
        stockProperty: 'stock',
      }).isActive,
    ).toBe(false);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'on'],
    ['an array', []],
    ['a number', 1],
  ])('is off for %s', (_label, raw) => {
    expect(normalizeB1SelectedWarehouseStockConfig(raw)).toEqual(OFF);
  });

  it.each([
    ['"true" string', 'true'],
    ['1', 1],
    ['false', false],
    ['missing', undefined],
  ])('is off when isActive is %s (strict true only)', (_label, isActive) => {
    expect(normalizeB1SelectedWarehouseStockConfig({ ...valid, isActive }).isActive).toBe(false);
  });

  it.each([
    ['non-string selector', { selectedWarehouseProperty: 42 }],
    ['non-string stock', { stockProperty: {} }],
    ['empty selector', { selectedWarehouseProperty: '' }],
    ['selector with spaces', { selectedWarehouseProperty: 'bodega seleccionada' }],
    ['selector starting with digit', { selectedWarehouseProperty: '1bodega' }],
    ['stock with uppercase', { stockProperty: 'Stock' }],
    ['equal names', { selectedWarehouseProperty: 'stock', stockProperty: 'stock' }],
  ])('is off for %s', (_label, override) => {
    expect(normalizeB1SelectedWarehouseStockConfig({ ...valid, ...override })).toEqual(OFF);
  });
});

describe('findB1WarehouseInStock', () => {
  it('returns the raw InStock of the matching warehouse', () => {
    expect(
      findB1WarehouseInStock([{ WarehouseCode: 'ALM-0002', InStock: 7 }], 'ALM-0002'),
    ).toEqual({ found: true, inStock: 7 });
  });

  it('treats a null InStock of a found row as 0', () => {
    expect(
      findB1WarehouseInStock([{ WarehouseCode: 'ALM-0002', InStock: null }], 'ALM-0002'),
    ).toEqual({ found: true, inStock: 0 });
  });

  it('reports found: false when the row is absent', () => {
    expect(
      findB1WarehouseInStock([{ WarehouseCode: 'ALM-0001', InStock: 3 }], 'ALM-0002'),
    ).toEqual({ found: false, inStock: null });
  });

  it('reports found: false for a non-array collection or empty code', () => {
    expect(findB1WarehouseInStock(undefined, 'ALM-0002').found).toBe(false);
    expect(findB1WarehouseInStock([{ WarehouseCode: 'ALM-0002', InStock: 1 }], '').found).toBe(false);
  });

  it('trims the code and the row code before comparing', () => {
    expect(
      findB1WarehouseInStock([{ WarehouseCode: ' ALM-0002 ', InStock: '5' }], ' ALM-0002'),
    ).toEqual({ found: true, inStock: 5 });
  });

  it('ignores null rows', () => {
    expect(
      findB1WarehouseInStock([null, { WarehouseCode: 'ALM-0002', InStock: 2 }], 'ALM-0002'),
    ).toEqual({ found: true, inStock: 2 });
  });
});
