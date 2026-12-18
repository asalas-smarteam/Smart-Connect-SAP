import { resolveS4CompanyOverlayFields } from '../../../src/domain/business-partners/s4-business-partner-company-code.service.js';

const SALES_AREA = { salesOrganization: 'ORGA', distributionChannel: '01', division: '00' };

describe('resolveS4CompanyOverlayFields', () => {
  it('returns the channel overlay scalars', () => {
    const config = { byDistributionChannel: { '01': { CustomerCompany: { ReconciliationAccount: '12100001' } } } };
    expect(resolveS4CompanyOverlayFields(config, SALES_AREA)).toEqual({ ReconciliationAccount: '12100001' });
  });

  it('uses the organization overlay when the channel has none', () => {
    const config = { bySalesOrganization: { ORGA: { CustomerCompany: { ReconciliationAccount: '12100002' } } } };
    expect(resolveS4CompanyOverlayFields(config, SALES_AREA)).toEqual({ ReconciliationAccount: '12100002' });
  });

  it('lets the channel win over the organization, merging the other fields', () => {
    const config = {
      bySalesOrganization: { ORGA: { CustomerCompany: { ReconciliationAccount: '1', PaymentTerms: 'Z030' } } },
      byDistributionChannel: { '01': { CustomerCompany: { ReconciliationAccount: '2' } } },
    };
    expect(resolveS4CompanyOverlayFields(config, SALES_AREA)).toEqual({ ReconciliationAccount: '2', PaymentTerms: 'Z030' });
  });

  it('excludes CompanyCode, empty, non-string and nested values; ignores defaults', () => {
    const config = {
      defaults: { CustomerCompany: { ReconciliationAccount: '9' } },
      byDistributionChannel: {
        '01': { CustomerCompany: { CompanyCode: '1000', ReconciliationAccount: ' ', PaymentTerms: 5, Nested: { a: 'b' } } },
      },
    };
    expect(resolveS4CompanyOverlayFields(config, SALES_AREA)).toEqual({});
  });

  it('never throws on a missing config or sales area', () => {
    expect(resolveS4CompanyOverlayFields(undefined, undefined)).toEqual({});
  });
});
