import { jest } from '@jest/globals';
import SelectedWarehouseStockConfigRepository from '../../../src/infrastructure/config/SelectedWarehouseStockConfigRepository.js';
import { SELECTED_WAREHOUSE_STOCK_CONFIG_KEY } from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

function models(values) {
  return {
    Configuration: {
      findOne: jest.fn(({ key }) => ({
        lean: async () => (Object.prototype.hasOwnProperty.call(values, key) ? { key, value: values[key] } : null),
      })),
    },
  };
}

describe('SelectedWarehouseStockConfigRepository', () => {
  const repository = new SelectedWarehouseStockConfigRepository();

  it('returns null when the key is not configured (feature off)', async () => {
    await expect(repository.getConfig({ tenantModels: models({}) })).resolves.toBeNull();
  });

  it('returns null when isActive is false', async () => {
    const tenantModels = models({
      [SELECTED_WAREHOUSE_STOCK_CONFIG_KEY]: {
        isActive: false, selectedWarehouseProperty: 'a', stockProperty: 'b',
      },
    });

    await expect(repository.getConfig({ tenantModels })).resolves.toBeNull();
  });

  it('returns the normalized config when active', async () => {
    const tenantModels = models({
      [SELECTED_WAREHOUSE_STOCK_CONFIG_KEY]: {
        isActive: true, selectedWarehouseProperty: 'a', stockProperty: 'b',
      },
    });

    await expect(repository.getConfig({ tenantModels })).resolves.toEqual({
      isActive: true,
      selectedWarehouseProperty: 'a',
      stockProperty: 'b',
      plantBySalesOrganization: {},
    });
  });

  it('never throws: a read failure means the feature is off', async () => {
    const logger = { warn: jest.fn() };
    const failing = new SelectedWarehouseStockConfigRepository({ logger });
    const tenantModels = { Configuration: { findOne: () => { throw new Error('mongo down'); } } };

    await expect(failing.getConfig({ tenantModels })).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'mongo down' }));
  });

  it('returns null without models', async () => {
    await expect(repository.getConfig({})).resolves.toBeNull();
  });
});
