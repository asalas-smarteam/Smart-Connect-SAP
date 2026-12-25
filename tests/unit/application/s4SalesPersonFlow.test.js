import { jest } from '@jest/globals';
import { ProcessHubspotCreateQuotation } from '../../../src/application/use-cases/ProcessHubspotCreateQuotation.js';
import { SAP_FLAVORS } from '../../../src/domain/sap/sap-flavor.constants.js';
import { PermanentWebhookError } from '../../../src/shared/errors/index.js';

// Invented codes and ids: the real ones live in the tenant configuration.
const BASE_CONFIG = {
  quotationType: 'ZQ01', salesOrganization: 'AAAA', distributionChannel: '01', division: 'SC',
};
const CHECK_ON = { ...BASE_CONFIG, salesPersonCheck: { enabled: true } };
const NO_OWNER_MSG = 'El negocio no tiene propietario. Asigna un vendedor y vuelve a enviarlo.';
const NO_SAP_MSG = 'El vendedor no tiene número de personal de SAP asignado. Pide que lo configuren y vuelve a enviar la cotización.';

function setup(salesDocumentConfig, { flavor = SAP_FLAVORS.S4, ownerMapping = null, ownerLookup } = {}) {
  const documentBusinessPartnerResolver = {
    findOrCreateForDocument: jest.fn(async () => ({
      cardCode: '500001', contactEmployeeResult: { internalCodes: [] }, contactEmployeeFailures: [],
    })),
  };
  const salesDocumentBuilder = {
    buildQuotationPayload: jest.fn(() => ({ to_Item: [] })),
  };
  const salesDocumentAdapter = {
    createQuotation: jest.fn(async () => ({ SalesQuotation: 'TD1' })),
  };
  const findOwnerMappingByHubspotOwner = jest.fn(ownerLookup ?? (async () => ownerMapping));
  const useCase = new ProcessHubspotCreateQuotation({
    runtimeRepository: {
      resolveRuntimeContext: async () => ({
        sapFlavor: flavor,
        sapConfig: {},
        hubspotCredentials: { _id: 'credential-1' },
        mappings: { dealOrdersQuotationsMappings: [] },
      }),
      findOwnerMappingByHubspotOwner,
      resolveGroupCodeDefaults: async () => ({}),
    },
    warehouseStockConfigRepository: { getWarehouseStockConfig: async () => ({ rawFields: [] }) },
    sapOrderAdapter: {},
    sapQuotationAdapter: {},
    hubspotWebhookAdapter: {},
    webhookReferenceRepository: {},
    sapDocumentLinkRepository: { findByDeal: async () => null, create: async () => ({}) },
    salesDocumentStrategyFactory: () => ({ documentBusinessPartnerResolver, salesDocumentBuilder, salesDocumentAdapter }),
    salesDocumentConfigRepository: { getSalesDocumentConfig: async () => salesDocumentConfig },
    buildWebhookSyncErrorEntry: (entry) => entry,
    buildErrorResponseSnapshot: (error) => ({ message: error.message }),
    buildWebhookSapAudit: () => ({}),
  });
  // Past the SAP call the use case needs HubSpot write-back stubs that these tests do not care
  // about, so `runUntilSap` ignores a failure after the quotation payload was built.
  const run = (owner) => useCase.execute({
    event: {
      payload: {
        deal: { hs_object_id: '900', ...(owner ? { hubspot_owner_id: owner } : {}) },
        lineItems: [{ hs_object_id: '1', hs_sku: 'MAT1', quantity: '1' }],
      },
    },
    tenantModels: {},
    tenantId: 't1',
    tenantKey: 'tenant_1',
    portalId: 'p1',
  });
  const runUntilSap = (owner) => run(owner).catch(() => {});
  const sapWasTouched = () => (
    documentBusinessPartnerResolver.findOrCreateForDocument.mock.calls.length
    + salesDocumentBuilder.buildQuotationPayload.mock.calls.length
    + salesDocumentAdapter.createQuotation.mock.calls.length
  );

  return {
    run, runUntilSap, sapWasTouched, documentBusinessPartnerResolver, salesDocumentBuilder, findOwnerMappingByHubspotOwner,
  };
}

describe('sales person rule in the S/4 quotation flow', () => {
  it('rejects a deal without owner before the customer and before SAP, and does not retry', async () => {
    const { run, sapWasTouched, findOwnerMappingByHubspotOwner } = setup(CHECK_ON);
    const error = await run().catch((e) => e);

    expect(error).toBeInstanceOf(PermanentWebhookError);
    expect(error.message).toBe(NO_OWNER_MSG);
    expect(sapWasTouched()).toBe(0);
    expect(findOwnerMappingByHubspotOwner).not.toHaveBeenCalled();
  });

  it.each([
    ['without OwnerMapping', null],
    ['with an OwnerMapping without sapOwnerId', { hubspotOwnerId: '77', sapOwnerId: '  ' }],
  ])('rejects an owner %s before the customer and before SAP', async (_label, ownerMapping) => {
    const { run, sapWasTouched } = setup(CHECK_ON, { ownerMapping });
    const error = await run('77').catch((e) => e);

    expect(error).toBeInstanceOf(PermanentWebhookError);
    expect(error.message).toBe(NO_SAP_MSG);
    expect(sapWasTouched()).toBe(0);
  });

  it('names the owner when the OwnerMapping already carries the name', async () => {
    const { run } = setup(CHECK_ON, { ownerMapping: { hubspotOwnerName: 'Ana Test', sapOwnerId: null } });

    await expect(run('77')).rejects.toThrow(
      'El vendedor Ana Test no tiene número de personal de SAP asignado. Pide que lo configuren y vuelve a enviar la cotización.'
    );
  });

  it('treats a failing OwnerMapping read as a retryable technical error, not a rejection', async () => {
    const boom = new Error('mongo down');
    const { run } = setup(CHECK_ON, { ownerLookup: async () => { throw boom; } });
    const error = await run('77').catch((e) => e);

    expect(error).toBeDefined();
    expect(error).not.toBeInstanceOf(PermanentWebhookError);
    expect(error.message).toBe('mongo down');
  });

  it('passes with an owner that has a SAP number and adds no OwnerMapping read over the option off', async () => {
    const off = setup(BASE_CONFIG, { ownerMapping: { sapOwnerId: '00000123' } });
    await off.runUntilSap('77');

    const {
      runUntilSap, documentBusinessPartnerResolver, salesDocumentBuilder, findOwnerMappingByHubspotOwner,
    } = setup(CHECK_ON, { ownerMapping: { sapOwnerId: '00000123' } });

    await runUntilSap('77');
    expect(documentBusinessPartnerResolver.findOrCreateForDocument).toHaveBeenCalled();
    expect(findOwnerMappingByHubspotOwner).toHaveBeenCalledTimes(
      off.findOwnerMappingByHubspotOwner.mock.calls.length
    );
    expect(salesDocumentBuilder.buildQuotationPayload.mock.calls[0][0].salesPersonId).toBe('00000123');
  });

  it.each([
    ['not configured', BASE_CONFIG],
    ['disabled', { ...BASE_CONFIG, salesPersonCheck: { enabled: false } }],
  ])('keeps today behavior when the option is %s', async (_label, config) => {
    const { runUntilSap, salesDocumentBuilder, findOwnerMappingByHubspotOwner } = setup(config);

    await runUntilSap();
    expect(findOwnerMappingByHubspotOwner).not.toHaveBeenCalled();
    expect(salesDocumentBuilder.buildQuotationPayload.mock.calls[0][0].salesPersonId).toBeNull();

    await runUntilSap('77');
    // Slp code and S/4 salesperson lookups, as before the option existed.
    expect(findOwnerMappingByHubspotOwner).toHaveBeenCalledTimes(2);
  });

  it('does not touch the B1 flow even with the option on', async () => {
    const { run, documentBusinessPartnerResolver, findOwnerMappingByHubspotOwner } = setup(
      CHECK_ON,
      { flavor: SAP_FLAVORS.B1 }
    );

    await run().catch(() => {});
    expect(documentBusinessPartnerResolver.findOrCreateForDocument).toHaveBeenCalled();
    expect(findOwnerMappingByHubspotOwner).not.toHaveBeenCalledWith(
      expect.objectContaining({ hubspotOwnerId: expect.anything() })
    );
  });
});
