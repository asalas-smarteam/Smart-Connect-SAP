import {
  S4SalesDocumentConfigRepository,
  S4_SALES_DOCUMENT_CONFIG_KEY,
} from '../../../src/infrastructure/config/S4SalesDocumentConfigRepository.js';

const read = (value) => new S4SalesDocumentConfigRepository().getSalesDocumentConfig({
  tenantModels: {
    Configuration: { findOne: () => ({ lean: async () => ({ value }) }) },
  },
});

describe('s4SalesDocument.quotationTypeBySalesArea', () => {
  it('is left out of the config when the table is absent, so the config is unchanged', async () => {
    const config = await read({ quotationType: 'ZQ01' });

    expect(config).not.toHaveProperty('quotationTypeBySalesArea');
    expect(config.quotationType).toBe('ZQ01');
  });

  it.each([[null], [{}], [[]], ['AAAA/02'], [{ 'AAAA/02': '' }]])(
    'is left out when it has no valid entry (%j)',
    async (table) => {
      expect(await read({ quotationType: 'ZQ01', quotationTypeBySalesArea: table }))
        .not.toHaveProperty('quotationTypeBySalesArea');
    }
  );

  it('normalizes keys (spaces removed, upper case) and drops invalid entries', async () => {
    const config = await read({
      quotationType: 'ZQ01',
      quotationTypeBySalesArea: { ' aaaa/02 ': ' ZQ02 ', 1: 'ZQ05', '02': 'ZQ04', 'BBBB/01': '', 'CCCC/01': null },
    });

    expect(config.quotationTypeBySalesArea).toEqual({ 'AAAA/02': 'ZQ02', 1: 'ZQ05', '02': 'ZQ04' });
    expect(config.quotationType).toBe('ZQ01');
  });

  it('does not touch the key name used to read the configuration', () => {
    expect(S4_SALES_DOCUMENT_CONFIG_KEY).toBe('s4SalesDocument');
  });
});
