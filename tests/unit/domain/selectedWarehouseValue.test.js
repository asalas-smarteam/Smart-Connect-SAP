import { parseSelectedWarehouseValue } from '../../../src/domain/warehouses/selected-warehouse-value.service.js';

describe('parseSelectedWarehouseValue', () => {
  it('splits PLANT-LOCATION on the first hyphen and uppercases the plant', () => {
    expect(parseSelectedWarehouseValue('PLANT_A-0108')).toEqual({ plant: 'PLANT_A', location: '0108' });
    expect(parseSelectedWarehouseValue(' plant_a - 0108 ')).toEqual({ plant: 'PLANT_A', location: '0108' });
    expect(parseSelectedWarehouseValue('plnt_b-D800')).toEqual({ plant: 'PLNT_B', location: 'D800' });
  });

  it('only the first hyphen separates the plant', () => {
    expect(parseSelectedWarehouseValue('PLNT-01-08')).toEqual({ plant: 'PLNT', location: '01-08' });
  });

  it('keeps a legacy bare location working, without a plant', () => {
    expect(parseSelectedWarehouseValue('0108')).toEqual({ plant: null, location: '0108' });
    expect(parseSelectedWarehouseValue('  d800 ')).toEqual({ plant: null, location: 'd800' });
  });

  it('returns null for empty or malformed values instead of throwing', () => {
    for (const value of [undefined, null, '', '   ', '-0108', 'PLNT-', 'PLNT- ', '-', 42, {}]) {
      expect(parseSelectedWarehouseValue(value)).toBeNull();
    }
  });
});
