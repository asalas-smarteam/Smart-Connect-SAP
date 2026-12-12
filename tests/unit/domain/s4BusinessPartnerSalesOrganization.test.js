import { jest } from '@jest/globals';
import { buildS4BusinessPartnerCreatePayload } from '../../../src/domain/business-partners/s4-business-partner-payload.service.js';
import { PermanentWebhookError } from '../../../src/shared/errors/index.js';

const ORG_TABLE = {
  ORGA: {
    CustomerCompany: { CompanyCode: 'CCA1' },
    CustomerSalesArea: {
      SalesOffice: 'OFA1',
      SupplyingPlant: 'PLA1',
      to_SalesAreaTax: [{ DepartureCountry: 'AA', CustomerTaxCategory: 'TAX1' }],
    },
  },
  ORGB: {
    CustomerCompany: { CompanyCode: 'CCB1' },
    CustomerSalesArea: {
      SalesOffice: 'OFB1',
      SupplyingPlant: 'PLB1',
      to_SalesAreaTax: [{ DepartureCountry: 'BB', CustomerTaxCategory: 'TAX1' }],
    },
  },
};

const CONFIG = {
  defaults: {
    BusinessPartner: { BusinessPartnerCategory: '2', BusinessPartnerGrouping: 'G1' },
    Customer: { CustomerAccountGroup: 'G1' },
    CustomerSalesArea: { Currency: 'XXX', SalesOffice: 'DEFAULT' },
  },
  bySalesOrganization: ORG_TABLE,
};

const salesArea = (org, channel = '01') => ({
  salesOrganization: org,
  distributionChannel: channel,
  division: '00',
});

const build = (org, { creationConfig = CONFIG, mapped = {}, ...extra } = {}) =>
  buildS4BusinessPartnerCreatePayload({
    mappedCompany: { BusinessPartnerFullName: 'ACME S.A.', ...mapped },
    creationConfig,
    salesArea: salesArea(org),
    ...extra,
  });

describe('tenants without a sales organization table', () => {
  it('keeps the channel overlay replacing the whole tax array, as before the org overlay existed', () => {
    const creationConfig = {
      defaults: {
        CustomerSalesArea: {
          to_SalesAreaTax: [{ DepartureCountry: 'AA', CustomerTaxCategory: 'TAX1', CustomerTaxClassification: '1' }],
        },
      },
      byDistributionChannel: {
        '01': {
          CustomerSalesArea: {
            to_SalesAreaTax: [{ DepartureCountry: 'AA', CustomerTaxCategory: 'TAX2', CustomerTaxClassification: '0' }],
          },
        },
      },
    };

    const payload = build('ORGA', { creationConfig });

    expect(payload.to_Customer.to_CustomerSalesArea[0].to_SalesAreaTax).toEqual([
      { DepartureCountry: 'AA', CustomerTaxCategory: 'TAX2', CustomerTaxClassification: '0' },
    ]);
  });
});

describe('sales organization overlay', () => {
  it('fills sales office, supplying plant and company code from the org row', () => {
    const payload = build('ORGA');

    expect(payload.to_Customer.to_CustomerCompany).toEqual([{ CompanyCode: 'CCA1' }]);
    expect(payload.to_Customer.to_CustomerSalesArea[0]).toMatchObject({
      Currency: 'XXX',
      SalesOffice: 'OFA1',
      SupplyingPlant: 'PLA1',
      SalesOrganization: 'ORGA',
    });
  });

  it('uses the row of each organization', () => {
    expect(build('ORGB').to_Customer.to_CustomerSalesArea[0].SupplyingPlant).toBe('PLB1');
  });

  it('merges into the company entry that carries other mapped fields', () => {
    const payload = build('ORGA', {
      mapped: { 'to_Customer.to_CustomerCompany.PaymentTerms': 'N30' },
    });

    expect(payload.to_Customer.to_CustomerCompany).toEqual([
      { PaymentTerms: 'N30', CompanyCode: 'CCA1' },
    ]);
  });

  it('fails fast with the organization in the message when a non-empty table has no row for it', () => {
    expect(() => build('ORGC')).toThrow(PermanentWebhookError);
    expect(() => build('ORGC')).toThrow(/ORGC/);
  });

  it.each([
    ['missing table', { defaults: CONFIG.defaults }],
    ['empty table', { defaults: CONFIG.defaults, bySalesOrganization: {} }],
  ])('leaves the payload unchanged with a %s', (_label, creationConfig) => {
    const payload = build('ORGC', { creationConfig });
    const baseline = build('ORGC', { creationConfig: { defaults: CONFIG.defaults } });

    expect(payload).toEqual(baseline);
    expect(payload.to_Customer.to_CustomerSalesArea[0].SalesOffice).toBe('DEFAULT');
    expect(payload.to_Customer.to_CustomerCompany).toBeUndefined();
  });

  it('wins over defaults but a channel overlay wins over the org overlay', () => {
    const creationConfig = {
      ...CONFIG,
      byDistributionChannel: {
        '01': { CustomerSalesArea: { SalesOffice: 'OFCH' } },
      },
    };
    const payload = build('ORGA', { creationConfig });

    expect(payload.to_Customer.to_CustomerSalesArea[0].SalesOffice).toBe('OFCH');
    expect(payload.to_Customer.to_CustomerSalesArea[0].SupplyingPlant).toBe('PLA1');
  });

  it('applies org BusinessPartner and Customer overlays below the channel ones', () => {
    const creationConfig = {
      defaults: CONFIG.defaults,
      bySalesOrganization: {
        ORGA: {
          BusinessPartner: { BusinessPartnerGrouping: 'GORG', Language: 'XX' },
          Customer: { CustomerAccountGroup: 'AORG' },
        },
      },
      byDistributionChannel: { '01': { BusinessPartner: { BusinessPartnerGrouping: 'GCH' } } },
    };
    const payload = build('ORGA', { creationConfig });

    expect(payload.BusinessPartnerGrouping).toBe('GCH');
    expect(payload.Language).toBe('XX');
    expect(payload.to_Customer.CustomerAccountGroup).toBe('AORG');
  });

  it('composes tax: country from the org overlay, classification from the channel overlay', () => {
    const creationConfig = {
      ...CONFIG,
      byDistributionChannel: {
        '01': {
          CustomerSalesArea: {
            to_SalesAreaTax: [{ CustomerTaxCategory: 'TAX1', CustomerTaxClassification: '1' }],
          },
        },
      },
    };
    const payload = build('ORGA', { creationConfig });

    expect(payload.to_Customer.to_CustomerSalesArea[0].to_SalesAreaTax).toEqual([
      { DepartureCountry: 'AA', CustomerTaxCategory: 'TAX1', CustomerTaxClassification: '1' },
    ]);
  });

  it('keeps tax entries of different categories from every layer', () => {
    const creationConfig = {
      defaults: {
        CustomerSalesArea: { to_SalesAreaTax: [{ CustomerTaxCategory: 'TAX9', CustomerTaxClassification: '0' }] },
      },
      bySalesOrganization: ORG_TABLE,
    };
    const payload = build('ORGA', { creationConfig });

    expect(payload.to_Customer.to_CustomerSalesArea[0].to_SalesAreaTax).toEqual([
      { CustomerTaxCategory: 'TAX9', CustomerTaxClassification: '0' },
      { DepartureCountry: 'AA', CustomerTaxCategory: 'TAX1' },
    ]);
  });

  it('applies to person partners using personDefaults as the base', () => {
    const payload = build('ORGB', {
      mapped: { FirstName: 'Ana', LastName: 'Perez' },
      creationConfig: { ...CONFIG, personDefaults: { CustomerSalesArea: { Currency: 'PPP' } } },
      category: 'person',
    });

    expect(payload.to_Customer.to_CustomerSalesArea[0]).toMatchObject({
      Currency: 'PPP',
      SalesOffice: 'OFB1',
    });
    expect(payload.to_Customer.to_CustomerCompany).toEqual([{ CompanyCode: 'CCB1' }]);
  });

  it('does not warn nor throw for a tenant without table', () => {
    const logger = { warn: jest.fn() };
    build('ORGC', { creationConfig: { defaults: CONFIG.defaults }, logger });
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
