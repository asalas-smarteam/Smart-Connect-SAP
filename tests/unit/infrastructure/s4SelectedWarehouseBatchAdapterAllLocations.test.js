import { jest } from '@jest/globals';
import S4SelectedWarehouseBatchAdapter from '../../../src/infrastructure/sap/products/S4SelectedWarehouseBatchAdapter.js';
import SelectedWarehouseStockConfigRepository from '../../../src/infrastructure/config/SelectedWarehouseStockConfigRepository.js';

const decoded = (call) => decodeURIComponent(call[0].query.$filter);

describe('S4SelectedWarehouseBatchAdapter allLocations', () => {
  const build = () => {
    const fetchAll = jest.fn(async () => []);
    const adapter = new S4SelectedWarehouseBatchAdapter({ transportFactory: () => ({ fetchAll }) });

    return { fetchAll, adapter };
  };

  it('reads every storage location of the plant when allLocations is set and none is given', async () => {
    const { adapter, fetchAll } = build();

    await adapter.resolveBatchRows({
      sapConfig: {}, plants: ['P100'], storageLocations: [], itemCodes: ['MAT1'], allLocations: true,
    });

    expect(fetchAll).toHaveBeenCalledTimes(1);
    expect(decoded(fetchAll.mock.calls[0])).not.toContain('StorageLocation');
  });

  it('pushes the allowed locations down to the filter when given', async () => {
    const { adapter, fetchAll } = build();

    await adapter.resolveBatchRows({
      sapConfig: {}, plants: ['P100'], storageLocations: ['W01'], itemCodes: ['MAT1'], allLocations: true,
    });

    expect(decoded(fetchAll.mock.calls[0])).toContain("StorageLocation eq 'W01'");
  });

  it('still makes no call for empty locations without the flag', async () => {
    const { adapter, fetchAll } = build();

    const result = await adapter.resolveBatchRows({
      sapConfig: {}, plants: ['P100'], storageLocations: [], itemCodes: ['MAT1'],
    });

    expect(result).toEqual({ stockRows: [], batchRows: [] });
    expect(fetchAll).not.toHaveBeenCalled();
  });
});

describe('SelectedWarehouseStockConfigRepository autoStock', () => {
  const models = (value) => ({
    Configuration: { findOne: () => ({ lean: async () => ({ key: 's4SelectedWarehouseStock', value }) }) },
  });
  const repository = new SelectedWarehouseStockConfigRepository({ logger: { warn: () => {} } });

  it('returns the autoStock block without selection properties', async () => {
    const config = await repository.getConfig({
      tenantModels: models({ isActive: true, autoStock: { isActive: true, totalProperty: 'stock_total' } }),
    });

    expect(config.autoStock).toEqual(expect.objectContaining({
      isActive: true, totalProperty: 'stock_total', batchDetailProperty: 'lotes_detalle',
    }));
  });

  it('returns null when the block is off and the selection properties are missing', async () => {
    const config = await repository.getConfig({
      tenantModels: models({ isActive: true, autoStock: { isActive: false } }),
    });

    expect(config).toBeNull();
  });
});
