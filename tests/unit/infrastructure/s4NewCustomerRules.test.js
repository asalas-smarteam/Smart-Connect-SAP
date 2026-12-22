import { jest } from '@jest/globals';
import { S4DocumentBusinessPartnerResolver } from '../../../src/infrastructure/sap/customers/S4DocumentBusinessPartnerResolver.js';
import { S4SalesDocumentConfigRepository } from '../../../src/infrastructure/config/S4SalesDocumentConfigRepository.js';

const TAX_PATH = '/API_BUSINESS_PARTNER/A_BusinessPartnerTaxNumber';
const BP_PATH = '/API_BUSINESS_PARTNER/A_BusinessPartner';
const CLERK_PATH = '/ZCREACION_BP_EXT_SRV/ZCustomerCompanyExtSet';

// Written as it would be stored, and read through the real repository.
const RAW_CONFIG = {
  defaults: {
    BusinessPartner: { BusinessPartnerCategory: '2' },
    BusinessPartnerRole: ['FLCU00', 'FLCU01'],
    CustomerCompany: { PaymentTerms: 'ZV01', CashPlanningGroup: '1' },
    CustomerSalesArea: {
      Currency: 'USD',
      SalesDistrict: 'ZRD001',
      ItemOrderProbabilityInPercent: '100',
      OrderCombinationIsAllowed: true,
      to_SalesAreaTax: [{ DepartureCountry: 'DO', CustomerTaxCategory: 'MWST', CustomerTaxClassification: '1' }],
    },
    Customer: { ResponsibleType: '99' },
  },
  byDistributionChannel: {
    '01': { CustomerCompany: { ReconciliationAccount: '1' } },
    '02': { CustomerCompany: { ReconciliationAccount: '2' } },
  },
  bySalesOrganization: {
    TMDO: { CustomerCompany: { CompanyCode: 'TMDO' } },
    MQDO: { CustomerCompany: { CompanyCode: 'MQDO' } },
    MQGT: { CustomerCompany: { CompanyCode: 'MQGT' }, CustomerSalesArea: { SalesGroup: 'MGT' } },
  },
  uppercaseOrganizationName: true,
  splitOrganizationName: true,
  taxIdValidation: { enabled: true, byTaxType: { DO1: { digits: 9, label: 'RNC' } } },
  duplicateCheck: { byTaxNumber: true, byName: true },
  allowedSalesAreaValues: { PriceListType: ['ZA', 'ZB'] },
  fiscalClassification: {
    enabled: true,
    default: '31',
    exempt: '44',
    byDistributionChannel: { '02': '46' },
    excludedSalesOrganizations: ['MQGT'],
    exemptProperty: 'cliente_exento',
  },
  completeCustomerFields: ['ResponsibleType', 'TaxNumberType'],
  accountingClerk: {
    enabled: true,
    previousAccount: 'NUEVO HANA',
    bySalesOrganization: { TMDO: { '01': '10080', '02': '10078' }, MQGT: { '*': '10081' } },
  },
  extendExisting: { enabled: true, salesAreaFields: ['Currency'] },
};

function setup({ rows = {}, failing = [], config = RAW_CONFIG } = {}) {
  const transport = {
    request: jest.fn(async ({ method, path }) => {
      if (failing.includes(path)) {
        throw Object.assign(new Error('SAP down'), { response: { status: 500 } });
      }
      if (method === 'post' && path === BP_PATH) {
        return { BusinessPartner: '500001' };
      }
      return rows[path] ?? [];
    }),
  };
  const configRepository = new S4SalesDocumentConfigRepository();
  const resolver = new S4DocumentBusinessPartnerResolver({
    transport,
    runtimeRepository: { resolveDefaultFindSAP: async () => 'BusinessPartner' },
    salesDocumentConfigRepository: configRepository,
    hubspotWebhookAdapter: {
      getAccessToken: async () => 'token', updateBusinessPartnerIds: jest.fn(async () => ({})),
    },
    logger: { warn: jest.fn() },
  });
  const run = ({ org = 'TMDO', channel = '01', ...company } = {}) => resolver.findOrCreateForDocument({
    company: { name: 'Acme SRL', cedula: '131000001', tipo: 'DO1', ...company },
    companyExists: true,
    payload: {},
    context: {
      mappings: {
        companyMappings: [
          ['BusinessPartner', 'idsap'],
          ['BusinessPartnerFullName', 'name'],
          ['to_BusinessPartnerTax.BPTaxType', 'tipo'],
          ['to_BusinessPartnerTax.BPTaxNumber', 'cedula'],
          ['to_Customer.to_CustomerSalesArea.PriceListType', 'lista'],
        ].map(([sourceField, targetField]) => ({ sourceField, targetField, isActive: true })),
      },
      tenantModels: { Configuration: { findOne: async () => ({ value: config }) } },
      hubspotCredentials: {},
    },
    auditTrail: { payload_SAP: {}, response_SAP: {} },
    salesArea: { salesOrganization: org, distributionChannel: channel, division: 'SC' },
  });
  const calls = (method, path) => transport.request.mock.calls
    .map(([request]) => request)
    .filter((request) => request.method === method && request.path.startsWith(path));

  return { run, calls };
}

describe('new S/4 customer rules', () => {
  it('creates the customer with the default values, the tax type and the accounting clerk', async () => {
    const { run, calls } = setup();
    const result = await run();
    const body = calls('post', BP_PATH)[0].body;

    expect(result.cardCode).toBe('500001');
    expect(body.OrganizationBPName1).toBe('ACME SRL');
    expect(body.to_Customer).toMatchObject({ ResponsibleType: '99', TaxNumberType: '31' });
    expect(body.to_Customer.to_CustomerCompany).toEqual([
      { PaymentTerms: 'ZV01', CashPlanningGroup: '1', CompanyCode: 'TMDO', ReconciliationAccount: '1' },
    ]);
    expect(body.to_Customer.to_CustomerSalesArea[0]).toMatchObject({
      SalesDistrict: 'ZRD001', ItemOrderProbabilityInPercent: '100', OrderCombinationIsAllowed: true,
    });
    expect(calls('patch', '/API_BUSINESS_PARTNER/A_Customer')[0].body)
      .toEqual({ ResponsibleType: '99', TaxNumberType: '31' });
    expect(calls('post', CLERK_PATH)[0].body).toEqual({
      Customer: '0000500001', CompanyCode: 'TMDO', PreviousAccount: 'NUEVO HANA', PersonnelNumber: '10080',
    });
  });

  it('links the customer SAP already has with that tax number and creates nothing', async () => {
    const { run, calls } = setup({
      rows: {
        [TAX_PATH]: [{ BusinessPartner: '700', BPTaxType: 'DO1', BPTaxNumber: '131000001' }],
        "/API_BUSINESS_PARTNER/A_Customer('700')": {
          to_CustomerCompany: [{ CompanyCode: 'TMDO' }],
          to_CustomerSalesArea: [{ SalesOrganization: 'TMDO', DistributionChannel: '01', Division: 'SC' }],
        },
      },
    });
    const result = await run();

    expect(result.cardCode).toBe('700');
    expect(result.businessPartnerResult).toMatchObject({ created: false, matchedBy: 'BPTaxNumber' });
    expect(calls('post', '/')).toHaveLength(0);
  });

  it('sends the clerk of the new organization when the linked customer is extended', async () => {
    const { run, calls } = setup({
      rows: {
        [TAX_PATH]: [{ BusinessPartner: '700', BPTaxType: 'DO1' }],
        "/API_BUSINESS_PARTNER/A_Customer('700')": {
          to_CustomerCompany: [{ CompanyCode: 'TMDO', ReconciliationAccount: '1' }],
          to_CustomerSalesArea: [{ SalesOrganization: 'TMDO', DistributionChannel: '01', Division: 'SC', Currency: 'USD' }],
        },
      },
    });
    await run({ org: 'MQGT' });

    expect(calls('post', CLERK_PATH).map(({ body }) => [body.CompanyCode, body.PersonnelNumber]))
      .toEqual([['MQGT', '10081']]);
  });

  it('stops when several customers share the tax number, or the name exists with another number', async () => {
    const several = setup({ rows: { [TAX_PATH]: [{ BusinessPartner: '700' }, { BusinessPartner: '701' }] } });
    await expect(several.run()).rejects.toThrow('Hay varios clientes en SAP');

    const sameName = setup({ rows: { [BP_PATH]: [{ BusinessPartner: '800', OrganizationBPName2: '' }] } });
    await expect(sameName.run()).rejects.toThrow('Verificar: ya existe en SAP un cliente con el nombre "ACME SRL"');
    expect(sameName.calls('post', '/')).toHaveLength(0);
  });

  it('ignores the same number under another tax type and a longer name', async () => {
    const { run } = setup({
      rows: {
        [TAX_PATH]: [{ BusinessPartner: '700', BPTaxType: 'DO3' }],
        [BP_PATH]: [{ BusinessPartner: '800', OrganizationBPName2: 'DEL ESTE' }],
      },
    });
    expect((await run()).cardCode).toBe('500001');
  });

  it('refuses bad data before writing anything in SAP', async () => {
    const { run, calls } = setup();
    await expect(run({ cedula: '1310' })).rejects.toThrow('debe tener 9 dígitos');
    await expect(run({ cedula: '' })).rejects.toThrow('no tiene número de identificación fiscal');
    await expect(run({ lista: 'ZX' })).rejects.toThrow('lista de precios');
    expect(calls('post', '/')).toHaveLength(0);
  });

  it('does not create a possible duplicate when the search fails', async () => {
    const { run, calls } = setup({ failing: [TAX_PATH] });
    await expect(run()).rejects.toThrow('SAP down');
    expect(calls('post', BP_PATH)).toHaveLength(0);
  });

  it('keeps the quotation going when the clerk service fails and leaves it in the audit', async () => {
    const { run } = setup({ failing: [CLERK_PATH] });
    const result = await run();
    expect(result.businessPartnerResult.responsePayload.completion)
      .toContainEqual({ step: 'accountingClerk', ok: false, status: 500, error: 'SAP down' });
  });

  it('exempt customer: tax type 44 and classification 0', async () => {
    const { run, calls } = setup();
    await run({ cliente_exento: 'true' });
    const customer = calls('post', BP_PATH)[0].body.to_Customer;
    expect(customer.TaxNumberType).toBe('44');
    expect(customer.to_CustomerSalesArea[0].to_SalesAreaTax[0].CustomerTaxClassification).toBe('0');
  });

  it('organization without clerk: reports by default, stops before creating with onMissing reject', async () => {
    const result = await setup().run({ org: 'MQDO' });
    expect(result.businessPartnerResult.responsePayload.completion)
      .toContainEqual({ step: 'accountingClerk', ok: false, status: null, error: 'clerkNotConfigured' });

    const strict = setup({
      config: { ...RAW_CONFIG, accountingClerk: { ...RAW_CONFIG.accountingClerk, onMissing: 'reject' } },
    });
    await expect(strict.run({ org: 'MQDO' })).rejects.toThrow('No hay empleado contable');
    expect(strict.calls('post', '/')).toHaveLength(0);
  });

  it('MQGT carries no tax number type', async () => {
    const { run, calls } = setup();
    await run({ org: 'MQGT', channel: '02' });
    expect(calls('post', BP_PATH)[0].body.to_Customer).not.toHaveProperty('TaxNumberType');
  });

  it('without the new blocks, SAP receives a single request: the creation', async () => {
    const { defaults, byDistributionChannel, bySalesOrganization } = RAW_CONFIG;
    const { run, calls } = setup({ config: { defaults, byDistributionChannel, bySalesOrganization } });
    await run({ cedula: '1' });
    expect(calls('get', '/')).toHaveLength(0);
    expect(calls('patch', '/')).toHaveLength(0);
    expect(calls('post', '/')).toHaveLength(1);
  });
});
