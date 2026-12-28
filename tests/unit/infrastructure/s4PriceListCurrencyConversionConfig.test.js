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

describe('s4PriceList.currencyConversion', () => {
  const repository = new TenantLineItemPriceConfigRepository();
  const resolve = async (currencyConversion) => repository.resolveS4PriceListConfig({
    tenantModels: buildTenantModels({
      defaultPriceListType: 'ZC',
      ...(currencyConversion === undefined ? {} : { currencyConversion }),
    }),
  });

  it.each([undefined, {}, { enabled: false }, { enabled: 'true' }, { enabled: 1 }, true, null])(
    'is off (and absent from the config) unless enabled is exactly true: %j',
    async (value) => {
      expect(await resolve(value)).not.toHaveProperty('currencyConversion');
    }
  );

  it('is on with no age limit by default', async () => {
    expect((await resolve({ enabled: true })).currencyConversion)
      .toEqual({ enabled: true, maxRateAgeDays: null });
  });

  it('reads maxRateAgeDays as a number of days (number or numeric string, 0 allowed)', async () => {
    expect((await resolve({ enabled: true, maxRateAgeDays: 7 })).currencyConversion.maxRateAgeDays).toBe(7);
    expect((await resolve({ enabled: true, maxRateAgeDays: '3' })).currencyConversion.maxRateAgeDays).toBe(3);
    expect((await resolve({ enabled: true, maxRateAgeDays: 0 })).currencyConversion.maxRateAgeDays).toBe(0);
  });

  it.each([null, '', '  ', 'seven', -1, NaN, Infinity, {}, [], true])(
    'an invalid maxRateAgeDays means no limit: %j',
    async (maxRateAgeDays) => {
      expect((await resolve({ enabled: true, maxRateAgeDays })).currencyConversion.maxRateAgeDays).toBeNull();
    }
  );
});
