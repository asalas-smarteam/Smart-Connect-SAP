import { jest } from '@jest/globals';
import { S4DocumentBusinessPartnerResolver } from '../../../src/infrastructure/sap/customers/S4DocumentBusinessPartnerResolver.js';
import { S4SalesDocumentConfigRepository } from '../../../src/infrastructure/config/S4SalesDocumentConfigRepository.js';
import ProcessWebhookDealEventBatch from '../../../src/application/use-cases/ProcessWebhookDealEventBatch.js';
import { buildNotifyWebhookFailure } from '../../../src/infrastructure/hubspot/webhookFailureNotifier.service.js';
import { buildSellerFailureNote } from '../../../src/domain/webhooks/sellerFailureNote.service.js';

const BP_PATH = '/API_BUSINESS_PARTNER/A_BusinessPartner';
const ROLE_PATH = '/API_BUSINESS_PARTNER/A_BusinessPartnerRole';
const CUSTOMER_PATH = "/API_BUSINESS_PARTNER/A_Customer('700')";
const AREA = { salesOrganization: 'TMDO', distributionChannel: '01', division: 'SC' };

const NEW_MESSAGE = 'La condición de pago "ZV04" es a crédito y el cliente no tiene crédito aprobado en SAP (le falta el rol UKM000). No se creó el cliente ni la cotización. Cambia la condición de pago de la empresa a una de contado, o pide que aprueben el crédito del cliente en SAP, y vuelve a enviar la cotización.';
const EXISTING_MESSAGE = 'El cliente 700 tiene la condición de pago "ZV04" (a crédito) y no tiene crédito aprobado en SAP (le falta el rol UKM000). No se creó la cotización. Pide que aprueben el crédito del cliente en SAP, o usa una condición de pago de contado, y vuelve a enviar la cotización.';

const BASE = {
  findFallbackField: 'to_BusinessPartnerTax.BPTaxLongNumber',
  defaults: {
    BusinessPartner: { BusinessPartnerCategory: '2' },
    BusinessPartnerRole: ['FLCU00', 'FLCU01'],
    CustomerCompany: { CompanyCode: 'TMDO' },
    CustomerSalesArea: { Currency: 'USD' },
  },
  extendExisting: { enabled: true, salesAreaFields: ['Currency'] },
};
const CHECK = {
  cashTerms: ['ZV01'],
  creditRole: 'UKM000',
  newCustomers: { enabled: true },
  existingCustomers: { enabled: true },
};
const withCheck = (check, extra = {}) => ({ ...BASE, ...extra, ...(check ? { creditTermsCheck: check } : {}) });
const withTerms = (terms) => ({
  ...BASE,
  defaults: { ...BASE.defaults, CustomerSalesArea: { ...BASE.defaults.CustomerSalesArea, CustomerPaymentTerms: terms } },
});

const COMPANY_MAPPINGS = [
  { sourceField: 'BusinessPartner', targetField: 'idsap', isActive: true },
  { sourceField: 'BusinessPartnerFullName', targetField: 'name', isActive: true },
  { sourceField: 'to_BusinessPartnerTax.BPTaxLongNumber', targetField: 'cedula', isActive: true },
];
const CONTACT_MAPPINGS = [
  { sourceField: 'FirstName', targetField: 'firstname', isActive: true },
  { sourceField: 'LastName', targetField: 'lastname', isActive: true },
];

function customerRow(terms) {
  return {
    to_CustomerCompany: [{ CompanyCode: 'TMDO' }],
    to_CustomerSalesArea: [{
      SalesOrganization: 'TMDO', DistributionChannel: '01', Division: 'SC', CustomerPaymentTerms: terms,
    }],
  };
}

function setup({ config, customer = null, roleRows = [], roleError = null } = {}) {
  const transport = {
    request: jest.fn(async ({ method, path }) => {
      if (method === 'post' && path === BP_PATH) {
        return { BusinessPartner: '500001' };
      }
      if (path === ROLE_PATH) {
        if (roleError) {
          throw roleError;
        }
        return roleRows;
      }
      if (path === CUSTOMER_PATH) {
        return customer;
      }
      if (path === `${BP_PATH}('700')`) {
        return { BusinessPartner: '700' };
      }
      return [];
    }),
  };
  const logger = { warn: jest.fn() };
  const resolver = new S4DocumentBusinessPartnerResolver({
    transport,
    runtimeRepository: { resolveDefaultFindSAP: async () => 'BusinessPartner' },
    salesDocumentConfigRepository: new S4SalesDocumentConfigRepository(),
    hubspotWebhookAdapter: { getAccessToken: async () => 'token', updateBusinessPartnerIds: jest.fn(async () => ({})) },
    logger,
  });
  const run = ({ person = false, idsap = '' } = {}) => resolver.findOrCreateForDocument({
    company: person ? null : { idsap, name: 'Acme SRL', cedula: '1234' },
    contact: person ? { firstname: 'Ana', lastname: 'Paz' } : null,
    companyExists: !person,
    contactExists: person,
    payload: {},
    context: {
      mappings: { companyMappings: COMPANY_MAPPINGS, contactBusinessPartnerMappings: CONTACT_MAPPINGS },
      tenantModels: { Configuration: { findOne: async () => ({ value: config }) } },
      hubspotCredentials: {},
    },
    auditTrail: { payload_SAP: {}, response_SAP: {} },
    salesArea: AREA,
  });
  const requests = (method, path) => transport.request.mock.calls
    .map(([request]) => request)
    .filter((request) => request.method === method && request.path.startsWith(path));

  return { run, requests, transport, logger };
}

describe('credit terms check: new customers (option 1)', () => {
  it('rejects credit terms without the credit role and never writes or reads more', async () => {
    const { run, requests, transport } = setup({ config: withCheck(CHECK, withTerms('ZV04')) });

    await expect(run()).rejects.toMatchObject({ permanent: true, message: NEW_MESSAGE });
    expect(requests('post', '/')).toHaveLength(0);
    expect(requests('get', ROLE_PATH)).toHaveLength(0);
    // Only the customer lookup by the fallback field happened: nothing after the payload was built.
    expect(transport.request.mock.calls.every(([request]) => request.method === 'get')).toBe(true);
  });

  it('rejects before the name duplicate check read', async () => {
    const { run, requests } = setup({
      config: withCheck(CHECK, { ...withTerms('ZV04'), duplicateCheck: { byName: true } }),
    });

    await expect(run()).rejects.toThrow(NEW_MESSAGE);
    expect(requests('get', BP_PATH).filter((r) => String(r.query?.$filter).includes('OrganizationBPName1'))).toHaveLength(0);
  });

  it('passes a cash term', async () => {
    const { run, requests } = setup({ config: withCheck(CHECK, withTerms('zv01 ')) });

    await expect(run()).resolves.toMatchObject({ cardCode: '500001', businessPartnerResult: { created: true } });
    expect(requests('post', BP_PATH)).toHaveLength(1);
  });

  it('passes credit terms when the payload carries the credit role', async () => {
    const config = withCheck(CHECK, {
      ...withTerms('ZV04'),
      defaults: { ...withTerms('ZV04').defaults, BusinessPartnerRole: ['FLCU00', 'UKM000'] },
    });
    const { run, requests } = setup({ config });

    await expect(run()).resolves.toMatchObject({ cardCode: '500001' });
    expect(requests('post', BP_PATH)).toHaveLength(1);
  });

  it('does not reject empty payment terms', async () => {
    const { run, requests } = setup({ config: withCheck(CHECK) });

    await expect(run()).resolves.toMatchObject({ cardCode: '500001' });
    expect(requests('post', BP_PATH)).toHaveLength(1);
  });

  it('does not apply the check without cashTerms and warns', async () => {
    const { run, logger } = setup({
      config: withCheck({ newCustomers: { enabled: true } }, withTerms('ZV04')),
    });

    await expect(run()).resolves.toMatchObject({ cardCode: '500001' });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({
      msg: expect.stringContaining('cashTerms is missing or empty'),
    }));
  });

  it('person defaults follow the configured list: a term outside it rejects every new person', async () => {
    const person = (terms) => ({
      ...BASE,
      personDefaults: {
        BusinessPartnerRole: ['FLCU00', 'FLCU01'],
        CustomerSalesArea: { Currency: 'USD', CustomerPaymentTerms: terms },
      },
      creditTermsCheck: CHECK,
    });
    const rejected = setup({ config: person('ZV23') });

    await expect(rejected.run({ person: true })).rejects.toThrow('La condición de pago "ZV23" es a crédito');
    expect(rejected.requests('post', '/')).toHaveLength(0);

    const accepted = setup({ config: { ...person('ZV23'), creditTermsCheck: { ...CHECK, cashTerms: ['ZV01', 'ZV23'] } } });

    await expect(accepted.run({ person: true })).resolves.toMatchObject({ cardCode: '500001' });
  });

  it('only checks new customers when only that option is on', async () => {
    const config = withCheck({ cashTerms: ['ZV01'], existingCustomers: { enabled: true } }, withTerms('ZV04'));
    const { run } = setup({ config });

    await expect(run()).resolves.toMatchObject({ cardCode: '500001' });
  });
});

describe('credit terms check: existing customers (option 2)', () => {
  const existing = { idsap: '700' };

  it('rejects credit terms when the role lookup returns no row (one GET, no writes)', async () => {
    const { run, requests } = setup({ config: withCheck(CHECK), customer: customerRow('ZV04') });

    await expect(run(existing)).rejects.toMatchObject({ permanent: true, message: EXISTING_MESSAGE });
    expect(requests('get', ROLE_PATH)).toHaveLength(1);
    expect(requests('get', ROLE_PATH)[0].query).toEqual({
      $filter: "BusinessPartner eq '700' and BusinessPartnerRole eq 'UKM000'",
      $select: 'BusinessPartner,BusinessPartnerRole',
    });
    expect(requests('post', '/')).toHaveLength(0);
    expect(requests('patch', '/')).toHaveLength(0);
  });

  it('passes credit terms when the customer holds the role', async () => {
    const { run, requests } = setup({
      config: withCheck(CHECK),
      customer: customerRow('ZV04'),
      roleRows: [{ BusinessPartner: '700', BusinessPartnerRole: 'UKM000' }],
    });

    await expect(run(existing)).resolves.toMatchObject({
      cardCode: '700',
      businessPartnerResult: { responsePayload: { creditTermsCheck: { status: 'checked', roleLookup: true } } },
    });
    expect(requests('get', ROLE_PATH)).toHaveLength(1);
  });

  it('makes no role call for a cash term', async () => {
    const { run, requests } = setup({ config: withCheck(CHECK), customer: customerRow('ZV01') });

    await expect(run(existing)).resolves.toMatchObject({ cardCode: '700' });
    expect(requests('get', ROLE_PATH)).toHaveLength(0);
  });

  it('does not reject empty terms and makes no role call', async () => {
    const { run, requests } = setup({ config: withCheck(CHECK), customer: customerRow('') });

    await expect(run(existing)).resolves.toMatchObject({ cardCode: '700' });
    expect(requests('get', ROLE_PATH)).toHaveLength(0);
  });

  it.each([
    ['a 503', Object.assign(new Error('Service Unavailable'), { response: { status: 503 } })],
    ['a timeout', Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' })],
    ['a 403', Object.assign(new Error('Forbidden'), { response: { status: 403 } })],
  ])('rethrows %s of the role lookup unchanged and never says "no credit"', async (_label, roleError) => {
    const { run, requests } = setup({ config: withCheck(CHECK), customer: customerRow('ZV04'), roleError });

    await expect(run(existing)).rejects.toBe(roleError);
    expect(roleError.message).not.toMatch(/crédito/);
    expect(requests('post', '/')).toHaveLength(0);
  });

  it('skips with a warning and an audit marker when the customer data was not read', async () => {
    const { run, requests, logger } = setup({
      config: withCheck(CHECK, { extendExisting: undefined }),
      customer: customerRow('ZV04'),
    });
    const result = await run(existing);

    expect(result.businessPartnerResult.responsePayload.creditTermsCheck).toMatchObject({ status: 'skipped' });
    expect(requests('get', ROLE_PATH)).toHaveLength(0);
    expect(requests('get', CUSTOMER_PATH)).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({
      msg: expect.stringContaining('credit terms check skipped'),
    }));
  });

  it('does not apply the check without cashTerms and warns', async () => {
    const { run, requests, logger } = setup({
      config: withCheck({ existingCustomers: { enabled: true } }),
      customer: customerRow('ZV04'),
    });

    await expect(run(existing)).resolves.toMatchObject({ cardCode: '700' });
    expect(requests('get', ROLE_PATH)).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({
      msg: expect.stringContaining('cashTerms is missing or empty'),
    }));
  });

  it('uses the terms copied into a sales area that is about to be created', async () => {
    const customer = {
      to_CustomerCompany: [{ CompanyCode: 'TMDO' }],
      to_CustomerSalesArea: [{
        SalesOrganization: 'OTHR', DistributionChannel: '01', Division: 'SC', Currency: 'USD', CustomerPaymentTerms: 'ZV04',
      }],
    };
    const config = withCheck(CHECK, {
      extendExisting: { enabled: true, salesAreaFields: ['Currency', 'CustomerPaymentTerms'] },
      bySalesOrganization: { TMDO: { CustomerSalesArea: { SalesGroup: 'G1' } } },
    });
    const { run, requests } = setup({ config, customer });

    await expect(run(existing)).rejects.toThrow(EXISTING_MESSAGE);
    expect(requests('post', '/')).toHaveLength(0);
  });
});

describe('credit terms check: off by default', () => {
  it.each([
    ['absent', undefined],
    ['both disabled', { cashTerms: ['ZV01'], newCustomers: { enabled: false }, existingCustomers: { enabled: 'true' } }],
  ])('behaves as before when the block is %s', async (_label, check) => {
    const newCustomer = setup({ config: withCheck(check, withTerms('ZV04')) });

    await expect(newCustomer.run()).resolves.toMatchObject({ cardCode: '500001' });
    expect(newCustomer.requests('get', ROLE_PATH)).toHaveLength(0);

    const existing = setup({ config: withCheck(check), customer: customerRow('ZV04') });
    const result = await existing.run({ idsap: '700' });

    expect(existing.requests('get', ROLE_PATH)).toHaveLength(0);
    expect(result.businessPartnerResult.responsePayload).not.toHaveProperty('creditTermsCheck');
  });
});

describe('credit terms check: config reader', () => {
  const read = (raw) => new S4SalesDocumentConfigRepository().getBusinessPartnerCreationConfig({
    tenantModels: { Configuration: { findOne: async () => ({ value: raw }) } },
  });

  it('keeps the previous shape when the keys are absent or not a literal true', async () => {
    expect(await read(BASE)).not.toHaveProperty('creditTermsCheck');
    expect(await read({
      ...BASE,
      creditTermsCheck: { cashTerms: ['ZV01'], newCustomers: { enabled: 'true' }, existingCustomers: { enabled: 1 } },
    })).not.toHaveProperty('creditTermsCheck');
  });

  it('normalizes terms, defaults the role and adds only the enabled options', async () => {
    const config = await read({
      ...BASE,
      creditTermsCheck: { cashTerms: [' zv01', 'ZV01', '', 'zv02 '], existingCustomers: { enabled: true } },
    });

    expect(config.creditTermsCheck).toEqual({
      cashTerms: ['ZV01', 'ZV02'],
      creditRole: 'UKM000',
      existingCustomers: { enabled: true },
    });
  });

  it('leaves cashTerms empty when missing', async () => {
    const config = await read({ ...BASE, creditTermsCheck: { newCustomers: { enabled: true } } });

    expect(config.creditTermsCheck.cashTerms).toEqual([]);
  });
});

describe('credit terms check: seller note', () => {
  const credit = () => {
    const error = Object.assign(new Error(EXISTING_MESSAGE), { permanent: true });
    error.sellerNoteContext = { sapOrigin: false, customer: { state: 'existing', cardCode: '700' }, zeroPricedMaterials: [] };
    return error;
  };

  it('passes the own message through the seller note untouched', () => {
    expect(buildSellerFailureNote({ error: credit(), lastError: EXISTING_MESSAGE })).toBeNull();
  });

  it('writes exactly one note with the raw message on a permanent rejection', async () => {
    const event = { _id: 'e1', retries: 0, maxRetries: 3, payload: { deal: { hs_object_id: 'deal-1' } } };
    const hubspotClient = {
      createNote: jest.fn().mockResolvedValue({ id: 'n1' }),
      associateObjectsDefault: jest.fn().mockResolvedValue({}),
      updateDeal: jest.fn(),
    };
    const useCase = new ProcessWebhookDealEventBatch({
      webhookEventRepository: {
        claimWaiting: jest.fn().mockResolvedValue([event]),
        markCompleted: jest.fn(),
        markFailed: jest.fn(),
      },
      processWebhookDealEvent: jest.fn().mockRejectedValue(credit()),
      logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
      maxRetries: 3,
      buildWebhookSyncErrorEntry: jest.fn(() => ({})),
      buildErrorResponseSnapshot: jest.fn(() => ({})),
      notifyWebhookFailure: buildNotifyWebhookFailure({
        hubspotClient,
        hubspotWebhookAdapter: { resolveAccessTokenForPortal: jest.fn().mockResolvedValue({ token: 't' }) },
        getWebhookFailureNotificationConfig: jest.fn().mockResolvedValue({ requireMessageHS: true, sellerFailureNotes: true }),
        resolveEventPayload: (item) => ({ deal: item.payload.deal }),
        logger: { warn: jest.fn(), error: jest.fn() },
      }),
    });

    await useCase.execute({ tenantModels: {}, portalId: 'p1' });

    expect(hubspotClient.createNote).toHaveBeenCalledTimes(1);
    expect(hubspotClient.createNote).toHaveBeenCalledWith('t', { body: EXISTING_MESSAGE });
  });
});
