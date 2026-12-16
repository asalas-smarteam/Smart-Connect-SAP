import { resolveS4CompanyCode } from '../../../src/domain/business-partners/s4-business-partner-company-code.service.js';

const SALES_AREA = { salesOrganization: 'ORGA', distributionChannel: '01', division: '00' };

describe('resolveS4CompanyCode', () => {
  it('reads the company code from defaults', () => {
    const config = { defaults: { CustomerCompany: { CompanyCode: '1000' } } };
    expect(resolveS4CompanyCode(config, SALES_AREA)).toBe('1000');
  });

  it('lets the sales organization overlay win over defaults', () => {
    const config = {
      defaults: { CustomerCompany: { CompanyCode: '1000' } },
      bySalesOrganization: { ORGA: { CustomerCompany: { CompanyCode: 'CCA1' } } },
    };
    expect(resolveS4CompanyCode(config, SALES_AREA)).toBe('CCA1');
  });

  it('lets the channel overlay win over the organization overlay, as at creation', () => {
    const config = {
      defaults: { CustomerCompany: { CompanyCode: '1000' } },
      bySalesOrganization: { ORGA: { CustomerCompany: { CompanyCode: 'CCA1' } } },
      byDistributionChannel: { '01': { CustomerCompany: { CompanyCode: 'CCC1' } } },
    };
    expect(resolveS4CompanyCode(config, SALES_AREA)).toBe('CCC1');
  });

  it('falls back to defaults when the organization has no row or no company code', () => {
    const config = {
      defaults: { CustomerCompany: { CompanyCode: '1000' } },
      bySalesOrganization: { OTHER: { CustomerCompany: { CompanyCode: 'CCB1' } }, ORGA: { CustomerCompany: {} } },
    };
    expect(resolveS4CompanyCode(config, SALES_AREA)).toBe('1000');
  });

  it('uses personDefaults for person partners and defaults otherwise', () => {
    const config = {
      defaults: { CustomerCompany: { CompanyCode: '1000' } },
      personDefaults: { CustomerCompany: { CompanyCode: '2000' } },
    };
    expect(resolveS4CompanyCode(config, SALES_AREA, 'person')).toBe('2000');
    expect(resolveS4CompanyCode(config, SALES_AREA)).toBe('1000');
  });

  it('returns null when nothing resolves', () => {
    expect(resolveS4CompanyCode({}, SALES_AREA)).toBeNull();
    expect(resolveS4CompanyCode(null, null)).toBeNull();
  });
});
