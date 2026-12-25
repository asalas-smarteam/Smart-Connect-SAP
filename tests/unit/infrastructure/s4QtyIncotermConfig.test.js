import { S4SalesDocumentConfigRepository } from '../../../src/infrastructure/config/S4SalesDocumentConfigRepository.js';
import TenantLineItemPriceConfigRepository from '../../../src/infrastructure/repositories/TenantLineItemPriceConfigRepository.js';

const modelsWith = (value) => ({
  Configuration: { findOne: () => ({ lean: async () => ({ value }) }) },
});
const readSalesDocument = (value) => new S4SalesDocumentConfigRepository()
  .getSalesDocumentConfig({ tenantModels: modelsWith(value) });
const readPriceList = (value) => new TenantLineItemPriceConfigRepository()
  .resolveS4PriceListConfig({ tenantModels: modelsWith({ defaultPriceListType: 'ZC', ...value }) });

describe('s4SalesDocument.incotermCheck', () => {
  it.each([
    ['absent', {}],
    ['disabled', { incotermCheck: { enabled: false, distributionChannels: ['02'] } }],
    ['not a boolean true', { incotermCheck: { enabled: 'true' } }],
    ['not an object', { incotermCheck: true }],
  ])('is left out of the config when it is %s', async (_label, extra) => {
    expect(await readSalesDocument({ quotationType: 'ZQ01', ...extra })).not.toHaveProperty('incotermCheck');
  });

  it('normalizes channels and excepted organizations when enabled', async () => {
    const config = await readSalesDocument({
      incotermCheck: { enabled: true, distributionChannels: [' 02 ', ''], exceptSalesOrganizations: [' bbbb', 'CCCC', 5] },
    });

    expect(config.incotermCheck).toEqual({
      enabled: true, distributionChannels: ['02'], exceptSalesOrganizations: ['BBBB', 'CCCC'],
    });
  });

  it('defaults to channel 02 and no exceptions when only enabled is set', async () => {
    expect((await readSalesDocument({ incotermCheck: { enabled: true } })).incotermCheck).toEqual({
      enabled: true, distributionChannels: ['02'], exceptSalesOrganizations: [],
    });
  });
});

describe('s4PriceList.preserveQuantity', () => {
  it('is off unless enabled is exactly true', async () => {
    expect((await readPriceList({})).preserveQuantity).toBe(false);
    expect((await readPriceList({ preserveQuantity: {} })).preserveQuantity).toBe(false);
    expect((await readPriceList({ preserveQuantity: { enabled: false } })).preserveQuantity).toBe(false);
    expect((await readPriceList({ preserveQuantity: { enabled: 'true' } })).preserveQuantity).toBe(false);
    expect((await readPriceList({ preserveQuantity: true })).preserveQuantity).toBe(false);
    expect((await readPriceList({ preserveQuantity: { enabled: true } })).preserveQuantity).toBe(true);
  });
});

describe('s4SalesDocument.salesPersonCheck', () => {
  it.each([
    ['not configured', {}],
    ['disabled', { salesPersonCheck: { enabled: false } }],
    ['not a boolean true', { salesPersonCheck: { enabled: 'true' } }],
    ['not an object', { salesPersonCheck: true }],
  ])('is absent when %s', async (_label, extra) => {
    expect(await readSalesDocument({ quotationType: 'ZQ01', ...extra })).not.toHaveProperty('salesPersonCheck');
  });

  it('is on only with a literal enabled true', async () => {
    expect((await readSalesDocument({ salesPersonCheck: { enabled: true } })).salesPersonCheck).toEqual({ enabled: true });
  });
});
