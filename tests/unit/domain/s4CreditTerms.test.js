import {
  buildExistingCustomerCreditMessage,
  buildNewCustomerCreditMessage,
  findSalesAreaPaymentTerms,
  isCreditTermsViolation,
} from '../../../src/domain/business-partners/s4-credit-terms.service.js';

const base = { cashTerms: ['ZV01'], creditRole: 'UKM000' };

describe('isCreditTermsViolation', () => {
  it('flags credit terms without the role', () => {
    expect(isCreditTermsViolation({ ...base, terms: 'ZV04', roles: ['FLCU00'] })).toBe(true);
  });

  it('accepts cash terms (trim and case insensitive), the role, and empty terms', () => {
    expect(isCreditTermsViolation({ ...base, terms: ' zv01 ', roles: [] })).toBe(false);
    expect(isCreditTermsViolation({ ...base, terms: 'ZV04', roles: ['flcu00', 'ukm000'] })).toBe(false);
    expect(isCreditTermsViolation({ ...base, terms: '  ', roles: [] })).toBe(false);
    expect(isCreditTermsViolation({ ...base, terms: undefined, roles: [] })).toBe(false);
  });

  it('never flags without a list of cash terms', () => {
    expect(isCreditTermsViolation({ terms: 'ZV04', roles: [], cashTerms: [] })).toBe(false);
    expect(isCreditTermsViolation({ terms: 'ZV04', roles: [], cashTerms: undefined })).toBe(false);
  });

  it('defaults the credit role to UKM000', () => {
    expect(isCreditTermsViolation({ terms: 'ZV04', roles: ['UKM000'], cashTerms: ['ZV01'] })).toBe(false);
  });
});

describe('messages', () => {
  it('uses the configured role, not a literal', () => {
    expect(buildNewCustomerCreditMessage({ terms: 'ZV04', creditRole: 'ZCRED' })).toContain('(le falta el rol ZCRED)');
    expect(buildExistingCustomerCreditMessage({ cardCode: '9', terms: 'ZV04', creditRole: 'ZCRED' }))
      .toContain('(le falta el rol ZCRED)');
  });
});

describe('findSalesAreaPaymentTerms', () => {
  const area = { salesOrganization: 'TMDO', distributionChannel: '01', division: 'SC' };
  const row = { SalesOrganization: 'TMDO', DistributionChannel: '01', Division: 'SC', CustomerPaymentTerms: 'ZV04' };

  it('reads the row of the document sales area, plain or wrapped in results', () => {
    expect(findSalesAreaPaymentTerms([row], area)).toBe('ZV04');
    expect(findSalesAreaPaymentTerms({ results: [row] }, area)).toBe('ZV04');
  });

  it('returns null without a row for that area and empty text for a row without terms', () => {
    expect(findSalesAreaPaymentTerms([{ ...row, DistributionChannel: '02' }], area)).toBeNull();
    expect(findSalesAreaPaymentTerms([{ ...row, CustomerPaymentTerms: '' }], area)).toBe('');
  });
});
