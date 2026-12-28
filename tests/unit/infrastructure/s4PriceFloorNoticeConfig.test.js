import { jest } from '@jest/globals';
import { S4SalesDocumentConfigRepository } from '../../../src/infrastructure/config/S4SalesDocumentConfigRepository.js';

async function readConfig(value) {
  const Configuration = {
    findOne: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue({ value }) }),
  };

  return new S4SalesDocumentConfigRepository().getSalesDocumentConfig({ tenantModels: { Configuration } });
}

describe('s4SalesDocument.priceFloorNotice normalization', () => {
  it('is absent by default', async () => {
    const config = await readConfig({ quotationType: 'AGN' });

    expect(config).not.toHaveProperty('priceFloorNotice');
  });

  it.each([false, 'true', 1, 'yes', null, undefined, {}])('stays off for enabled=%j', async (enabled) => {
    const config = await readConfig({ priceFloorNotice: { enabled, maxDiscountPercent: 10 } });

    expect(config).not.toHaveProperty('priceFloorNotice');
  });

  it('ignores a malformed block', async () => {
    const config = await readConfig({ priceFloorNotice: 'on' });

    expect(config).not.toHaveProperty('priceFloorNotice');
  });

  it('turns on with a literal true and reads the general and per-organization percentages', async () => {
    const config = await readConfig({
      priceFloorNotice: {
        enabled: true,
        maxDiscountPercent: 10,
        maxDiscountPercentBySalesOrganization: { ' org1 ': 15, ORG2: 0 },
      },
    });

    expect(config.priceFloorNotice).toEqual({
      enabled: true,
      maxDiscountPercent: 10,
      maxDiscountPercentBySalesOrganization: { ORG1: 15, ORG2: 0 },
    });
  });

  it('keeps the option on with no percentage configured', async () => {
    const config = await readConfig({ priceFloorNotice: { enabled: true } });

    expect(config.priceFloorNotice).toEqual({
      enabled: true,
      maxDiscountPercent: null,
      maxDiscountPercentBySalesOrganization: {},
    });
  });

  it.each([-5, 101, NaN, Infinity, '10', true, [], {}])('treats a general percentage of %j as not configured', async (value) => {
    const config = await readConfig({ priceFloorNotice: { enabled: true, maxDiscountPercent: value } });

    expect(config.priceFloorNotice.maxDiscountPercent).toBeNull();
  });

  it('drops invalid per-organization entries so that organization falls back to the general percentage', async () => {
    const config = await readConfig({
      priceFloorNotice: {
        enabled: true,
        maxDiscountPercent: 10,
        maxDiscountPercentBySalesOrganization: { ORG1: 150, ORG2: '5', ORG3: 5, '  ': 7 },
      },
    });

    expect(config.priceFloorNotice.maxDiscountPercentBySalesOrganization).toEqual({ ORG3: 5 });
  });

  it('ignores a per-organization table that is not an object', async () => {
    const config = await readConfig({
      priceFloorNotice: { enabled: true, maxDiscountPercentBySalesOrganization: [10] },
    });

    expect(config.priceFloorNotice.maxDiscountPercentBySalesOrganization).toEqual({});
  });
});
