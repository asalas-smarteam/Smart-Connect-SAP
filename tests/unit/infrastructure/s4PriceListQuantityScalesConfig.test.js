import { jest } from '@jest/globals';
import TenantLineItemPriceConfigRepository from '../../../src/infrastructure/repositories/TenantLineItemPriceConfigRepository.js';

function buildTenantModels(value) {
  return {
    Configuration: {
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ key: 's4PriceList', value }),
      }),
    },
  };
}

describe('s4PriceList.quantityScales', () => {
  const repository = new TenantLineItemPriceConfigRepository();
  const resolve = async (quantityScales) => repository.resolveS4PriceListConfig({
    tenantModels: buildTenantModels({
      defaultPriceListType: 'ZC',
      ...(quantityScales === undefined ? {} : { quantityScales }),
    }),
  });

  it.each([undefined, {}, { enabled: false }, { enabled: 'true' }, { enabled: 1 }, true, null])(
    'is off (and absent from the config) unless enabled is exactly true: %j',
    async (value) => {
      expect(await resolve(value)).not.toHaveProperty('quantityScales');
    }
  );

  it('is on only with enabled: true', async () => {
    expect((await resolve({ enabled: true })).quantityScales).toEqual({ enabled: true });
  });
});
