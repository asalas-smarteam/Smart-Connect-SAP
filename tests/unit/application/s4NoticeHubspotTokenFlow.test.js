import { jest } from '@jest/globals';
import ProcessHubspotCreateQuotation from '../../../src/application/use-cases/ProcessHubspotCreateQuotation.js';

// The business partner resolver only returns a HubSpot token when it had to write customer ids
// back. For an existing customer it returns null, and the notices must ask for their own token.
const S4_CONFIG = {
  quotationType: 'AGN',
  salesOrganization: 'ORG1',
  distributionChannel: 'CH',
  division: 'DIV',
  salesPersonPartnerFunction: null,
  priceConditionType: 'ZPR0',
};
const CREDIT = { creditLimitNotice: { enabled: true, creditSegment: 'SEG1' } };
const floor = (maxDiscountPercent) => ({
  priceFloorNotice: { enabled: true, maxDiscountPercent, maxDiscountPercentBySalesOrganization: {} },
});
const BOTH_ON = { ...CREDIT, ...floor(10) };

const EXPOSURE_ROW = {
  BusinessPartner: '100053',
  CreditSegment: 'SEG1',
  CreditSegmentCurrency: 'USD',
  CreditLimitIsZero: false,
  CreditLimitAmount: '3000.0000',
  StaticCreditExposureAmount: '1500.0000',
  DynamicCreditExposureAmount: '1000.0000',
};
// Available credit is 500 and the quotation is 1200: the credit notice has a note to write.
const CREATED = {
  DocEntry: null,
  DocNum: null,
  DocumentNumber: 'TD10007321',
  DocumentLines: [],
  TotalNetAmount: '1200.00',
  TransactionCurrency: 'USD',
  TotalCreditCheckStatus: '',
};

const event = {
  _id: 'event-1',
  eventType: 'createQuotation',
  payload: {
    portalId: '1',
    deal: { hs_object_id: 'deal-1' },
    company: { name: 'Acme', hs_object_id: 'c1' },
    line_items: [{ hubspot_id: 'li-1', name: 'Product A', hs_sku: 'A01', quantity: '1', price: '85' }],
  },
};
const tenantModels = { WebhookEvent: {}, SapDocumentLink: {} };
const hubspotCredentials = { _id: 'cred-1', clientConfigId: 'cfg-1' };

// Priced 85 against a list price of 100: below the minimum for a 10% maximum discount (90).
const quotationPayload = () => ({
  TransactionCurrency: 'USD',
  to_Item: [{
    Material: 'A01',
    to_PricingElement: [{ ConditionType: 'ZPR0', ConditionRateValue: '85', ConditionCurrency: 'USD' }],
  }],
});

function buildHarness({
  config = BOTH_ON,
  resolverToken = null,
  getAccessToken = jest.fn().mockResolvedValue('requested-token'),
} = {}) {
  const reader = {
    readCreditExposure: jest.fn().mockResolvedValue([EXPOSURE_ROW]),
    readExchangeRate: jest.fn().mockResolvedValue(null),
    readQuotationTotals: jest.fn().mockResolvedValue(null),
  };
  const listPriceReader = {
    resolveListPrices: jest.fn().mockResolvedValue({
      listPricesByMaterial: { A01: { price: 100, currency: 'USD', conditionQuantity: 1 } },
      warnings: [],
    }),
  };
  const notifyCredit = jest.fn().mockResolvedValue({ written: true, reason: null });
  const notifyFloor = jest.fn().mockResolvedValue({ written: true, reason: null });
  const updateAfterSap = jest.fn().mockResolvedValue({});
  const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };

  const useCase = new ProcessHubspotCreateQuotation({
    runtimeRepository: {
      resolveRuntimeContext: jest.fn().mockResolvedValue({
        mappings: { productMappings: [], dealMappings: [], dealOrdersQuotationsMappings: [] },
        sapConfig: {},
        hubspotCredentials,
        taxCodes: [],
        miscPriceCalculationConfig: null,
        sapFlavor: 'S4',
      }),
      resolveGroupCodeDefaults: jest.fn().mockResolvedValue(null),
      resolveAddressExtensionMappings: jest.fn().mockResolvedValue([]),
      resolveAddressStreetMaxLength: jest.fn().mockResolvedValue(100),
      findOwnerMappingByHubspotOwner: jest.fn().mockResolvedValue(null),
    },
    sapOrderAdapter: {},
    sapQuotationAdapter: {},
    hubspotWebhookAdapter: { updateAfterSap, getAccessToken },
    webhookReferenceRepository: { persistReferences: jest.fn() },
    sapDocumentLinkRepository: {
      findByDeal: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    salesDocumentConfigRepository: { getSalesDocumentConfig: async () => ({ ...S4_CONFIG, ...config }) },
    salesDocumentStrategyFactory: () => ({
      documentBusinessPartnerResolver: {
        findOrCreateForDocument: jest.fn().mockResolvedValue({
          cardCode: '100053',
          businessPartnerResult: { created: false },
          contactEmployeeResult: { created: false, internalCodes: [] },
          contactEmployeeFailures: [],
          hubspotToken: resolverToken,
          dealContactIsContactEmployee: false,
        }),
      },
      salesDocumentBuilder: { buildQuotationPayload: () => quotationPayload() },
      salesDocumentAdapter: { createQuotation: jest.fn().mockResolvedValue(CREATED) },
      creditExposureReader: reader,
      quotationUnitResolver: listPriceReader,
    }),
    notifyCreditLimitNotice: notifyCredit,
    notifyPriceFloorNotice: notifyFloor,
    buildWebhookSyncErrorEntry: jest.fn((entry) => entry),
    buildErrorResponseSnapshot: jest.fn((error) => ({ message: error.message })),
    buildWebhookSapAudit: jest.fn((auditTrail) => ({ auditTrail })),
    logger,
  });

  return { useCase, getAccessToken, notifyCredit, notifyFloor, updateAfterSap, logger };
}

const run = (harness) => harness.useCase.execute({ event, tenantModels, tenantKey: 'tenant-a' });
const audits = (result) => result.sapAudit.auditTrail.response_SAP;

describe('ProcessHubspotCreateQuotation notices ask for their own HubSpot token', () => {
  it('existing customer (token null): both notes are written with the requested token, asked for ONCE', async () => {
    const harness = buildHarness();

    const result = await run(harness);

    expect(harness.getAccessToken).toHaveBeenCalledTimes(1);
    expect(harness.getAccessToken).toHaveBeenCalledWith({ tenantModels, hubspotCredentials });
    expect(harness.notifyCredit).toHaveBeenCalledWith(expect.objectContaining({ token: 'requested-token', dealId: 'deal-1' }));
    expect(harness.notifyFloor).toHaveBeenCalledWith(expect.objectContaining({ token: 'requested-token', dealId: 'deal-1' }));
    expect(audits(result).creditLimitNotice).toMatchObject({ outcome: 'notified', noteWritten: true });
    expect(audits(result).priceFloorNotice).toMatchObject({ outcome: 'notified', noteWritten: true });
  });

  it('existing customer, only the price floor notice on: asks once and writes the note', async () => {
    const harness = buildHarness({ config: floor(10) });

    const result = await run(harness);

    expect(harness.getAccessToken).toHaveBeenCalledTimes(1);
    expect(harness.notifyFloor).toHaveBeenCalledWith(expect.objectContaining({ token: 'requested-token' }));
    expect(audits(result).priceFloorNotice).toMatchObject({ outcome: 'notified', noteWritten: true });
  });

  it('existing customer, only the credit limit notice on: asks once and writes the note', async () => {
    const harness = buildHarness({ config: CREDIT });

    const result = await run(harness);

    expect(harness.getAccessToken).toHaveBeenCalledTimes(1);
    expect(harness.notifyCredit).toHaveBeenCalledWith(expect.objectContaining({ token: 'requested-token' }));
    expect(audits(result).creditLimitNotice).toMatchObject({ outcome: 'notified', noteWritten: true });
  });

  it('uses the token that already came and never requests another', async () => {
    const harness = buildHarness({ resolverToken: 'resolver-token' });

    await run(harness);

    expect(harness.getAccessToken).not.toHaveBeenCalled();
    expect(harness.notifyCredit).toHaveBeenCalledWith(expect.objectContaining({ token: 'resolver-token' }));
    expect(harness.notifyFloor).toHaveBeenCalledWith(expect.objectContaining({ token: 'resolver-token' }));
  });

  it('does not request a token when no note has to be written', async () => {
    // A 90% maximum discount puts the minimum at 10, so the 85 line is fine: nothing to write.
    const harness = buildHarness({ config: floor(90) });

    const result = await run(harness);

    expect(audits(result).priceFloorNotice.outcome).toBe('within_floor');
    expect(harness.notifyFloor).not.toHaveBeenCalled();
    expect(harness.getAccessToken).not.toHaveBeenCalled();
  });

  it('when requesting the token fails, the quotation is not affected and both audits record it', async () => {
    const harness = buildHarness({ getAccessToken: jest.fn().mockRejectedValue(new Error('token service down')) });

    const result = await run(harness);

    expect(result.cardCode).toBe('100053');
    expect(harness.getAccessToken).toHaveBeenCalledTimes(1);
    expect(harness.notifyCredit).not.toHaveBeenCalled();
    expect(harness.notifyFloor).not.toHaveBeenCalled();
    expect(audits(result).creditLimitNotice).toMatchObject({
      outcome: 'token_unavailable',
      noteWritten: false,
      error: 'token service down',
    });
    expect(audits(result).priceFloorNotice).toMatchObject({
      outcome: 'token_unavailable',
      noteWritten: false,
      error: 'token service down',
    });
    expect(harness.logger.error).toHaveBeenCalledTimes(2);
    expect(harness.updateAfterSap).toHaveBeenCalledTimes(1);
  });

  it('with both notices off there is no token request at all', async () => {
    const harness = buildHarness({ config: {} });

    const result = await run(harness);

    expect(harness.getAccessToken).not.toHaveBeenCalled();
    expect(harness.notifyCredit).not.toHaveBeenCalled();
    expect(harness.notifyFloor).not.toHaveBeenCalled();
    expect(audits(result)).not.toHaveProperty('creditLimitNotice');
    expect(audits(result)).not.toHaveProperty('priceFloorNotice');
  });

  it('leaves the write-back untouched: it still receives the resolver token (null here)', async () => {
    const harness = buildHarness();

    await run(harness);

    expect(harness.updateAfterSap).toHaveBeenCalledWith(expect.objectContaining({ token: null }));
  });
});
