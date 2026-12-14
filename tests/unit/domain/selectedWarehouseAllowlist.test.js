import {
  isWarehouseAllowedForPlants,
  normalizeSelectedWarehouseStockConfig,
} from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

describe('allowedWarehousesByPlant config', () => {
  const VALID = {
    isActive: true,
    selectedWarehouseProperty: 'selected_warehouse',
    stockProperty: 'selected_warehouse_stock',
  };

  it('is omitted when absent, empty or malformed', () => {
    for (const value of [undefined, {}, 'x', [], { A: [] }, { A: 'x' }, { '': ['1'] }, { A: [1, null, ' '] }]) {
      expect(normalizeSelectedWarehouseStockConfig({ ...VALID, allowedWarehousesByPlant: value }))
        .not.toHaveProperty('allowedWarehousesByPlant');
    }
  });

  it('uppercases plants, trims and deduplicates locations, ignores bad entries', () => {
    const config = normalizeSelectedWarehouseStockConfig({
      ...VALID,
      allowedWarehousesByPlant: { ' plant_a ': [' 0108 ', '0108', 'D800', 7, ''], PLANT_B: 'bad', PLANT_C: [] },
    });

    expect(config.allowedWarehousesByPlant).toEqual({ PLANT_A: ['0108', 'D800'] });
  });
});

describe('isWarehouseAllowedForPlants', () => {
  const config = normalizeSelectedWarehouseStockConfig({
    isActive: true,
    selectedWarehouseProperty: 'a',
    stockProperty: 'b',
    allowedWarehousesByPlant: { PLANT_A: ['0108'] },
  });

  it('restricts only the plants present in the allowlist', () => {
    expect(isWarehouseAllowedForPlants(config, ['PLANT_A'], '0108')).toBe(true);
    expect(isWarehouseAllowedForPlants(config, ['PLANT_A'], '0109')).toBe(false);
    expect(isWarehouseAllowedForPlants(config, ['PLANT_B'], '0109')).toBe(true);
  });

  it('requires every restricted plant to allow the location', () => {
    expect(isWarehouseAllowedForPlants(config, ['PLANT_B', 'PLANT_A'], '0109')).toBe(false);
  });

  it('allows everything without an allowlist', () => {
    expect(isWarehouseAllowedForPlants({}, ['PLANT_A'], '0109')).toBe(true);
  });
});
