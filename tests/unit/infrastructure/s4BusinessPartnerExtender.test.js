import { jest } from '@jest/globals';
import { S4BusinessPartnerExtender } from '../../../src/infrastructure/sap/customers/S4BusinessPartnerExtender.js';
import { PermanentWebhookError } from '../../../src/shared/errors/index.js';

const SALES_AREA = { salesOrganization: 'ORGA', distributionChannel: '01', division: '00' };

const ENABLED_CONFIG = {
  defaults: { CustomerCompany: { CompanyCode: '1000' } },
  extendExisting: {
    enabled: true,
    companyFields: ['ReconciliationAccount', 'PaymentTerms'],
    salesAreaFields: ['PaymentTerms', 'CustomerPricingProcedure'],
  },
};

const COMPANY_1000 = { CompanyCode: '1000', ReconciliationAccount: '0012100000', PaymentTerms: 'Z030' };
const COMPANY_2000 = { CompanyCode: '2000', ReconciliationAccount: '0013100000', PaymentTerms: 'Z060' };
const AREA_ORGA_02 = {
  SalesOrganization: 'ORGA', DistributionChannel: '02', Division: '00',
  PaymentTerms: 'Z045', CustomerPricingProcedure: '1',
};
const AREA_MATCH = { ...AREA_ORGA_02, DistributionChannel: '01' };
const AREA_OTHER_ORG = {
  SalesOrganization: 'ORGB', DistributionChannel: '01', Division: '00',
  PaymentTerms: 'Z090', CustomerPricingProcedure: '9',
};

function customer({ companies = [], areas = [] } = {}) {
  return { Customer: '100053', to_CustomerCompany: companies, to_CustomerSalesArea: areas };
}

function build({ read, writeError } = {}) {
  const request = jest.fn(async ({ method }) => {
    if (method === 'get') {
      if (read instanceof Error) {
        throw read;
      }
      return read;
    }
    if (writeError) {
      throw writeError;
    }
    return { ok: true };
  });
  const logger = { warn: jest.fn(), info: jest.fn() };
  return { extender: new S4BusinessPartnerExtender({ transport: { request }, logger }), request, logger };
}

const run = (extender, overrides = {}) => extender.ensureExtended({
  businessPartner: '100053',
  salesArea: SALES_AREA,
  creationConfig: ENABLED_CONFIG,
  ...overrides,
});

const writes = (request) => request.mock.calls.map(([arg]) => arg).filter((arg) => arg.method === 'post');

describe('S4BusinessPartnerExtender', () => {
  it('requires a transport', () => {
    expect(() => new S4BusinessPartnerExtender({})).toThrow(/transport/);
  });

  it('does nothing and sends no request when disabled or the block is absent', async () => {
    const { extender, request } = build({ read: customer() });

    await expect(run(extender, { creationConfig: { defaults: ENABLED_CONFIG.defaults } })).resolves.toBeNull();
    await expect(run(extender, {
      creationConfig: { ...ENABLED_CONFIG, extendExisting: { ...ENABLED_CONFIG.extendExisting, enabled: false } },
    })).resolves.toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('does nothing for a partner that was just created', async () => {
    const { extender, request } = build({ read: customer() });

    await expect(run(extender, { created: true })).resolves.toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('reads the customer with both associations expanded', async () => {
    const { extender, request } = build({ read: customer({ companies: [COMPANY_1000], areas: [AREA_MATCH] }) });

    await run(extender);

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      method: 'get',
      path: "/API_BUSINESS_PARTNER/A_Customer('100053')",
      query: { $expand: 'to_CustomerCompany,to_CustomerSalesArea' },
    });
  });

  it('is idempotent: no writes when company code and sales area already exist', async () => {
    const { extender, request } = build({ read: customer({ companies: [COMPANY_1000], areas: [AREA_MATCH] }) });

    const result = await run(extender);

    expect(writes(request)).toEqual([]);
    expect(result.extended).toEqual({ company: false, salesArea: false });
  });

  it('extends only the company code, copying the configured fields from the first entry', async () => {
    const { extender, request } = build({
      read: customer({ companies: [COMPANY_2000, { ...COMPANY_1000, CompanyCode: '3000' }], areas: [AREA_MATCH] }),
    });

    const result = await run(extender);

    expect(writes(request)).toEqual([{
      method: 'post',
      path: '/API_BUSINESS_PARTNER/A_CustomerCompany',
      body: {
        Customer: '100053', CompanyCode: '1000', ReconciliationAccount: '0013100000', PaymentTerms: 'Z060',
      },
    }]);
    expect(result.extended).toEqual({ company: true, salesArea: false });
  });

  it('extends only the sales area, preferring a source with the same sales organization', async () => {
    const { extender, request } = build({
      read: customer({ companies: [COMPANY_1000], areas: [AREA_OTHER_ORG, AREA_ORGA_02] }),
    });

    const result = await run(extender);

    expect(writes(request)).toEqual([{
      method: 'post',
      path: '/API_BUSINESS_PARTNER/A_CustomerSalesArea',
      body: {
        Customer: '100053', SalesOrganization: 'ORGA', DistributionChannel: '01', Division: '00',
        PaymentTerms: 'Z045', CustomerPricingProcedure: '1',
      },
    }]);
    expect(result.extended).toEqual({ company: false, salesArea: true });
  });

  it('falls back to the first sales area entry when none shares the organization', async () => {
    const { extender, request } = build({ read: customer({ companies: [COMPANY_1000], areas: [AREA_OTHER_ORG] }) });

    await run(extender);

    expect(writes(request)[0].body).toMatchObject({ PaymentTerms: 'Z090', CustomerPricingProcedure: '9' });
  });

  it('extends both, company before sales area', async () => {
    const { extender, request } = build({ read: customer({ companies: [COMPANY_2000], areas: [AREA_ORGA_02] }) });

    const result = await run(extender);

    expect(writes(request).map((call) => call.path)).toEqual([
      '/API_BUSINESS_PARTNER/A_CustomerCompany',
      '/API_BUSINESS_PARTNER/A_CustomerSalesArea',
    ]);
    expect(result.extended).toEqual({ company: true, salesArea: true });
  });

  it('accepts OData v2 { results } wrappers for the associations', async () => {
    const { extender, request } = build({
      read: {
        Customer: '100053',
        to_CustomerCompany: { results: [COMPANY_2000] },
        to_CustomerSalesArea: { results: [AREA_MATCH] },
      },
    });

    await run(extender);

    expect(writes(request)).toHaveLength(1);
  });

  it('skips empty source values instead of copying them', async () => {
    const { extender, request } = build({
      read: customer({
        companies: [{ CompanyCode: '2000', ReconciliationAccount: '  ', PaymentTerms: 'Z060' }],
        areas: [AREA_MATCH],
      }),
    });

    await run(extender);

    expect(writes(request)[0].body).toEqual({ Customer: '100053', CompanyCode: '1000', PaymentTerms: 'Z060' });
  });

  it('copies only the configured fields', async () => {
    const { extender, request } = build({ read: customer({ companies: [COMPANY_2000], areas: [AREA_MATCH] }) });

    await run(extender, {
      creationConfig: {
        ...ENABLED_CONFIG,
        extendExisting: { ...ENABLED_CONFIG.extendExisting, companyFields: ['PaymentTerms'] },
      },
    });

    expect(writes(request)[0].body).toEqual({ Customer: '100053', CompanyCode: '1000', PaymentTerms: 'Z060' });
  });

  it('resolves the company code from the sales organization overlay', async () => {
    const { extender, request } = build({ read: customer({ companies: [COMPANY_1000], areas: [AREA_MATCH] }) });

    await run(extender, {
      creationConfig: {
        ...ENABLED_CONFIG,
        bySalesOrganization: { ORGA: { CustomerCompany: { CompanyCode: 'CCA1' } } },
      },
    });

    expect(writes(request)[0].body.CompanyCode).toBe('CCA1');
  });

  it('skips the company extension with a warning when no company code resolves', async () => {
    const { extender, request, logger } = build({ read: customer({ companies: [COMPANY_2000], areas: [AREA_ORGA_02] }) });

    const result = await run(extender, { creationConfig: { extendExisting: ENABLED_CONFIG.extendExisting } });

    expect(logger.warn).toHaveBeenCalled();
    expect(writes(request).map((call) => call.path)).toEqual(['/API_BUSINESS_PARTNER/A_CustomerSalesArea']);
    expect(result.extended).toEqual({ company: false, salesArea: true });
  });

  it('skips the sales area extension when the sales area is incomplete', async () => {
    const { extender, request } = build({ read: customer({ companies: [COMPANY_2000], areas: [AREA_ORGA_02] }) });

    const result = await run(extender, { salesArea: { salesOrganization: 'ORGA', distributionChannel: '01' } });

    expect(writes(request).map((call) => call.path)).toEqual(['/API_BUSINESS_PARTNER/A_CustomerCompany']);
    expect(result.extended).toEqual({ company: true, salesArea: false });
  });

  it('makes no request at all when neither the company code nor the sales area can be used', async () => {
    const { extender, request } = build({ read: customer() });

    const result = await run(extender, {
      creationConfig: { extendExisting: ENABLED_CONFIG.extendExisting },
      salesArea: null,
    });

    expect(request).not.toHaveBeenCalled();
    expect(result.extended).toEqual({ company: false, salesArea: false });
  });

  it('fails permanently when the partner is not a customer (404)', async () => {
    const notFound = Object.assign(new Error('not found'), { response: { status: 404 } });
    const { extender, request } = build({ read: notFound });

    await expect(run(extender)).rejects.toThrow(PermanentWebhookError);
    await expect(run(extender)).rejects.toThrow(/not a customer/i);
    expect(writes(request)).toEqual([]);
  });

  it('propagates other read errors unchanged', async () => {
    const boom = Object.assign(new Error('gateway down'), { response: { status: 503 } });
    const { extender } = build({ read: boom });

    await expect(run(extender)).rejects.toBe(boom);
  });

  it('fails permanently when there is no company entry to copy from', async () => {
    const { extender, request } = build({ read: customer({ companies: [], areas: [AREA_MATCH] }) });

    await expect(run(extender)).rejects.toThrow(PermanentWebhookError);
    await expect(run(extender)).rejects.toThrow(/reconciliation account/i);
    expect(writes(request)).toEqual([]);
  });

  it('fails permanently when there is no sales area entry to copy from', async () => {
    const { extender, request } = build({ read: customer({ companies: [COMPANY_1000], areas: [] }) });

    await expect(run(extender)).rejects.toThrow(PermanentWebhookError);
    await expect(run(extender)).rejects.toThrow(/sales area/i);
    expect(writes(request)).toEqual([]);
  });

  it('propagates SAP write errors unchanged, without retrying or continuing', async () => {
    const rejected = Object.assign(new Error('SAP rejected'), { response: { status: 400 } });
    const { extender, request } = build({
      read: customer({ companies: [COMPANY_2000], areas: [AREA_ORGA_02] }),
      writeError: rejected,
    });

    await expect(run(extender)).rejects.toBe(rejected);
    expect(writes(request)).toHaveLength(1);
  });

  it('does not cache: each call reads the customer again', async () => {
    const { extender, request } = build({ read: customer({ companies: [COMPANY_1000], areas: [AREA_MATCH] }) });

    await run(extender);
    await run(extender);

    expect(request.mock.calls.filter(([arg]) => arg.method === 'get')).toHaveLength(2);
  });
});
