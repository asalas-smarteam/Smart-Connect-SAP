import { jest } from '@jest/globals';
import { SelectedWarehouseStockConfigRepository } from '../../../src/infrastructure/config/SelectedWarehouseStockConfigRepository.js';

function buildTenantModels(findOneResult) {
  const findOne = jest.fn(() => ({ lean: async () => findOneResult }));
  const findOneAndUpdate = jest.fn();
  return { tenantModels: { Configuration: { findOne, findOneAndUpdate } }, findOne, findOneAndUpdate };
}

describe('SelectedWarehouseStockConfigRepository.getConfig', () => {
  it('reads the key with findOne and never upserts', async () => {
    const { tenantModels, findOne, findOneAndUpdate } = buildTenantModels({
      value: { isActive: true, selectedWarehouseProperty: 'bodega_seleccionada', stockProperty: 'stock' },
    });

    const config = await new SelectedWarehouseStockConfigRepository().getConfig({ tenantModels });

    expect(findOne).toHaveBeenCalledWith({ key: 'selectedWarehouseStock' });
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(config).toEqual({
      isActive: true,
      selectedWarehouseProperty: 'bodega_seleccionada',
      stockProperty: 'stock',
    });
  });

  it('is off when the document is missing', async () => {
    const { tenantModels } = buildTenantModels(null);
    await expect(new SelectedWarehouseStockConfigRepository().getConfig({ tenantModels }))
      .resolves.toEqual({ isActive: false });
  });

  it('is off for an invalid value', async () => {
    const { tenantModels } = buildTenantModels({
      value: { isActive: true, selectedWarehouseProperty: 'REPLACE_ME', stockProperty: 'stock' },
    });
    await expect(new SelectedWarehouseStockConfigRepository().getConfig({ tenantModels }))
      .resolves.toEqual({ isActive: false });
  });

  it('is off and does not throw when findOne rejects', async () => {
    const tenantModels = {
      Configuration: { findOne: jest.fn(() => ({ lean: async () => { throw new Error('db down'); } })) },
    };
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(new SelectedWarehouseStockConfigRepository().getConfig({ tenantModels }))
      .resolves.toEqual({ isActive: false });
  });

  it('is off when there is no Configuration model', async () => {
    await expect(new SelectedWarehouseStockConfigRepository().getConfig({ tenantModels: {} }))
      .resolves.toEqual({ isActive: false });
  });
});
