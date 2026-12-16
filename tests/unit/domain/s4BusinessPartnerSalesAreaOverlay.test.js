import { resolveS4SalesAreaOverlayFields } from '../../../src/domain/business-partners/s4-business-partner-sales-area-overlay.service.js';

const SALES_AREA = { salesOrganization: 'ORG1', distributionChannel: '10', division: '00' };

describe('resolveS4SalesAreaOverlayFields', () => {
  it('returns an empty object when there is no config or no overlay rows', () => {
    expect(resolveS4SalesAreaOverlayFields(undefined, SALES_AREA)).toEqual({});
    expect(resolveS4SalesAreaOverlayFields({ byDistributionChannel: {}, bySalesOrganization: {} }, SALES_AREA)).toEqual({});
    expect(resolveS4SalesAreaOverlayFields({ bySalesOrganization: { ORG2: { CustomerSalesArea: { Currency: 'USD' } } } }, SALES_AREA)).toEqual({});
  });

  it('layers the organization overlay under the channel overlay, like the creation builder', () => {
    const config = {
      bySalesOrganization: { ORG1: { CustomerSalesArea: { Currency: 'USD', SalesGroup: '001' } } },
      byDistributionChannel: { 10: { CustomerSalesArea: { Currency: 'EUR', ShippingCondition: '01' } } },
    };

    expect(resolveS4SalesAreaOverlayFields(config, SALES_AREA)).toEqual({
      Currency: 'EUR', SalesGroup: '001', ShippingCondition: '01',
    });
  });

  it('keeps only non-empty string scalars (no arrays, objects, numbers or blanks)', () => {
    const config = {
      bySalesOrganization: {
        ORG1: {
          CustomerSalesArea: {
            to_SalesAreaTax: [{ CustomerTaxCategory: 'X' }],
            Nested: { a: 1 },
            Blank: '   ',
            Empty: '',
            Count: 3,
            Currency: 'USD',
          },
        },
      },
    };

    expect(resolveS4SalesAreaOverlayFields(config, SALES_AREA)).toEqual({ Currency: 'USD' });
  });

  it('does not let an empty channel value erase an organization value', () => {
    const config = {
      bySalesOrganization: { ORG1: { CustomerSalesArea: { Currency: 'USD' } } },
      byDistributionChannel: { 10: { CustomerSalesArea: { Currency: '' } } },
    };

    expect(resolveS4SalesAreaOverlayFields(config, SALES_AREA)).toEqual({ Currency: 'USD' });
  });
});
