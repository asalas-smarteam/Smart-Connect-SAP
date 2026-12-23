import { jest } from '@jest/globals';
import { ProcessHubspotCreateQuotation } from '../../../src/application/use-cases/ProcessHubspotCreateQuotation.js';
import { SAP_FLAVORS } from '../../../src/domain/sap/sap-flavor.constants.js';

// Invented codes and ids: the real ones live in the tenant configuration.
const BASE_CONFIG = {
  quotationType: 'ZQ01', salesOrganization: 'AAAA', distributionChannel: '01', division: 'SC',
};
const INCOTERM_CHECK = { enabled: true, distributionChannels: ['02'], exceptSalesOrganizations: ['BBBB'] };

function setup(salesDocumentConfig) {
  const documentBusinessPartnerResolver = {
    findOrCreateForDocument: jest.fn(async () => ({ cardCode: '500001' })),
  };
  const salesDocumentBuilder = { build: jest.fn(() => ({})), buildPayload: jest.fn(() => ({})) };
  const salesDocumentAdapter = {
    createDocument: jest.fn(async () => ({ DocEntry: 1, DocNum: 1 })),
    createQuotation: jest.fn(async () => ({ SalesQuotation: 'TD1' })),
  };
  const useCase = new ProcessHubspotCreateQuotation({
    runtimeRepository: {
      resolveRuntimeContext: async () => ({
        sapFlavor: SAP_FLAVORS.S4,
        sapConfig: {},
        hubspotCredentials: { _id: 'credential-1' },
        mappings: {
          dealOrdersQuotationsMappings: [
            { sourceField: 'IncotermsClassification', targetField: 'incoterm', isActive: true },
            { sourceField: 'SalesOrganization', targetField: 'sales_organization', isActive: true },
            { sourceField: 'DistributionChannel', targetField: 'distribution_channel', isActive: true },
          ],
        },
      }),
    },
    sapOrderAdapter: {},
    sapQuotationAdapter: {},
    hubspotWebhookAdapter: {},
    webhookReferenceRepository: {},
    sapDocumentLinkRepository: { findByDeal: async () => null },
    salesDocumentStrategyFactory: () => ({ documentBusinessPartnerResolver, salesDocumentBuilder, salesDocumentAdapter }),
    salesDocumentConfigRepository: { getSalesDocumentConfig: async () => salesDocumentConfig },
    buildWebhookSyncErrorEntry: (entry) => entry,
    buildErrorResponseSnapshot: (error) => ({ message: error.message }),
    buildWebhookSapAudit: () => ({}),
  });
  const run = ({ org = 'AAAA', channel = '02', incoterm } = {}) => useCase.execute({
    event: {
      payload: {
        deal: {
          hs_object_id: '900', sales_organization: org, distribution_channel: channel, incoterm,
        },
        lineItems: [{ hs_object_id: '1', hs_sku: 'MAT1', quantity: '1' }],
      },
    },
    tenantModels: {},
    tenantId: 't1',
    tenantKey: 'tenant_1',
    portalId: 'p1',
  });
  const sapWasTouched = () => (
    documentBusinessPartnerResolver.findOrCreateForDocument.mock.calls.length
    + salesDocumentBuilder.build.mock.calls.length
    + salesDocumentBuilder.buildPayload.mock.calls.length
    + salesDocumentAdapter.createDocument.mock.calls.length
    + salesDocumentAdapter.createQuotation.mock.calls.length
  );

  return { run, sapWasTouched, documentBusinessPartnerResolver };
}

describe('export incoterm rule in the S/4 quotation flow', () => {
  it('rejects an export quotation without incoterm before the customer and before SAP', async () => {
    const { run, sapWasTouched } = setup({ ...BASE_CONFIG, incotermCheck: INCOTERM_CHECK });

    await expect(run()).rejects.toThrow(/canal 02 no tiene incoterm/);
    expect(sapWasTouched()).toBe(0);
  });

  it('lets an export quotation with incoterm reach the customer step', async () => {
    const { run, documentBusinessPartnerResolver } = setup({ ...BASE_CONFIG, incotermCheck: INCOTERM_CHECK });

    await run({ incoterm: 'FOB' }).catch(() => {});
    expect(documentBusinessPartnerResolver.findOrCreateForDocument).toHaveBeenCalled();
  });

  it.each([
    ['excepted sales organization', { org: 'BBBB', channel: '02' }],
    ['local channel', { org: 'AAAA', channel: '01' }],
  ])('does not ask for the incoterm in a %s', async (_label, deal) => {
    const { run, documentBusinessPartnerResolver } = setup({ ...BASE_CONFIG, incotermCheck: INCOTERM_CHECK });

    await run(deal).catch(() => {});
    expect(documentBusinessPartnerResolver.findOrCreateForDocument).toHaveBeenCalled();
  });

  it.each([
    ['not configured', BASE_CONFIG],
    ['disabled', { ...BASE_CONFIG, incotermCheck: { ...INCOTERM_CHECK, enabled: false } }],
  ])('does not ask for the incoterm when the option is %s', async (_label, config) => {
    const { run, documentBusinessPartnerResolver } = setup(config);

    await run().catch(() => {});
    expect(documentBusinessPartnerResolver.findOrCreateForDocument).toHaveBeenCalled();
  });
});
