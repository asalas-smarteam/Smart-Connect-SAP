import { jest } from '@jest/globals';
import ProcessHubspotCreateQuotation from '../../../src/application/use-cases/ProcessHubspotCreateQuotation.js';

const S4_CONFIG = {
  quotationType: 'AGN',
  salesOrganization: 'ORG',
  distributionChannel: 'CH',
  division: 'DIV',
  salesPersonPartnerFunction: null,
  priceConditionType: null,
};
const NOTICE_ON = { creditLimitNotice: { enabled: true, creditSegment: 'SEG1' } };

const EXPOSURE_ROW = {
  BusinessPartner: '100053',
  CreditSegment: 'SEG1',
  CreditSegmentCurrency: 'USD',
  CreditLimitIsZero: false,
  CreditLimitAmount: '3000.0000',
  StaticCreditExposureAmount: '1500.0000',
  DynamicCreditExposureAmount: '1000.0000',
};

// What SAP is expected to return on create (NOT verified: no POST was ever run against SAP).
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
    line_items: [{ hubspot_id: 'li-1', hs_sku: 'A01', quantity: '1', price: '10' }],
  },
};
const tenantModels = { WebhookEvent: {}, SapDocumentLink: {} };

function buildRuntimeRepository(sapFlavor) {
  return {
    resolveRuntimeContext: jest.fn().mockResolvedValue({
      mappings: {
        productMappings: [],
        dealMappings: [],
        dealOrdersQuotationsMappings: [],
      },
      sapConfig: {},
      hubspotCredentials: { _id: 'cred-1', clientConfigId: 'cfg-1' },
      taxCodes: [],
      miscPriceCalculationConfig: null,
      sapFlavor,
    }),
    resolveGroupCodeDefaults: jest.fn().mockResolvedValue(null),
    resolveAddressExtensionMappings: jest.fn().mockResolvedValue([]),
    resolveAddressStreetMaxLength: jest.fn().mockResolvedValue(100),
    findOwnerMappingByHubspotOwner: jest.fn().mockResolvedValue(null),
  };
}

function buildHarness({
  sapFlavor = 'S4',
  config = NOTICE_ON,
  created = CREATED,
  exposure = [EXPOSURE_ROW],
  exposureError = null,
  rate = null,
  rateError = null,
  totals = null,
  totalsError = null,
  noteResult = { written: true, reason: null },
  withReader = true,
  withNotifier = true,
  updateAfterSap = jest.fn().mockResolvedValue({}),
  existingLink = null,
} = {}) {
  const order = [];
  const reader = {
    readCreditExposure: jest.fn(async () => {
      if (exposureError) throw exposureError;
      return exposure;
    }),
    readExchangeRate: jest.fn(async () => {
      if (rateError) throw rateError;
      return rate;
    }),
    readQuotationTotals: jest.fn(async () => {
      if (totalsError) throw totalsError;
      return totals;
    }),
  };
  const notify = jest.fn(async () => {
    order.push('note');
    if (noteResult instanceof Error) throw noteResult;
    return noteResult;
  });
  const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };
  const create = jest.fn(async () => {
    order.push('link');
    return {};
  });
  const findByDeal = jest.fn().mockResolvedValue(existingLink);
  const afterSap = jest.fn(async (...args) => {
    order.push('updateAfterSap');
    return updateAfterSap(...args);
  });
  const createQuotation = jest.fn().mockResolvedValue(created);

  const useCase = new ProcessHubspotCreateQuotation({
    runtimeRepository: buildRuntimeRepository(sapFlavor),
    sapOrderAdapter: {},
    sapQuotationAdapter: {},
    hubspotWebhookAdapter: { updateAfterSap: afterSap },
    webhookReferenceRepository: { persistReferences: jest.fn() },
    sapDocumentLinkRepository: { findByDeal, create },
    salesDocumentConfigRepository: {
      getSalesDocumentConfig: async () => ({ ...S4_CONFIG, ...config }),
    },
    salesDocumentStrategyFactory: () => ({
      documentBusinessPartnerResolver: {
        findOrCreateForDocument: jest.fn().mockResolvedValue({
          cardCode: '100053',
          businessPartnerResult: { created: false },
          contactEmployeeResult: { created: false, internalCodes: [] },
          contactEmployeeFailures: [],
          hubspotToken: 'tok',
          dealContactIsContactEmployee: false,
        }),
      },
      salesDocumentBuilder: { buildQuotationPayload: () => ({ to_Item: [] }) },
      salesDocumentAdapter: { createQuotation },
      ...(withReader ? { creditExposureReader: reader } : {}),
    }),
    ...(withNotifier ? { notifyCreditLimitNotice: notify } : {}),
    buildWebhookSyncErrorEntry: jest.fn((entry) => entry),
    buildErrorResponseSnapshot: jest.fn((error) => ({ message: error.message })),
    buildWebhookSapAudit: jest.fn((auditTrail) => ({ auditTrail })),
    logger,
  });

  return { useCase, reader, notify, logger, create, findByDeal, createQuotation, order, afterSap };
}

const run = (harness) => harness.useCase.execute({ event, tenantModels, tenantKey: 'tenant-a' });
const noticeAudit = (result) => result.sapAudit.auditTrail.response_SAP.creditLimitNotice;

describe('ProcessHubspotCreateQuotation credit limit notice (S/4)', () => {
  it('writes ONE note when the amount exceeds the available credit, after the link and before the write-back', async () => {
    const harness = buildHarness();

    const result = await run(harness);

    expect(harness.notify).toHaveBeenCalledTimes(1);
    const args = harness.notify.mock.calls[0][0];
    expect(args).toMatchObject({ tenantModels, tenantKey: 'tenant-a', token: 'tok', dealId: 'deal-1' });
    expect(args.body).toContain('TD10007321');
    expect(args.body).toContain('Monto de la cotización (sin impuestos): USD 1,200.00');
    expect(args.body).toContain('Crédito disponible: USD 500.00');
    expect(args.body).toContain('Se pasa por: USD 700.00');
    expect(args.body).not.toContain('SEG1');
    expect(harness.order).toEqual(['link', 'note', 'updateAfterSap']);
    expect(result.docEntry).toBeNull();
    expect(noticeAudit(result)).toMatchObject({
      outcome: 'notified',
      noteWritten: true,
      totalCreditCheckStatus: '',
      totalCreditCheckStatusSource: 'create_response',
      amount: '1200.00',
      currency: 'USD',
      limit: '3000.00',
      used: '2500.00',
      available: '500.00',
      exceedsBy: '700.00',
    });
    expect(harness.reader.readExchangeRate).not.toHaveBeenCalled();
    expect(harness.reader.readQuotationTotals).not.toHaveBeenCalled();
    expect(harness.reader.readCreditExposure).toHaveBeenCalledWith({ cardCode: '100053', creditSegment: 'SEG1' });
  });

  it('writes no note when the amount is within the available credit', async () => {
    const harness = buildHarness({ created: { ...CREATED, TotalNetAmount: '400.00' } });

    const result = await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
    expect(noticeAudit(result)).toMatchObject({ outcome: 'not_exceeded', noteWritten: false });
  });

  it('writes no note when the amount equals the available credit exactly', async () => {
    const harness = buildHarness({ created: { ...CREATED, TotalNetAmount: '500.00' } });

    await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
  });

  it('writes no note for a customer without a credit account and reads nothing else', async () => {
    const harness = buildHarness({ exposure: [] });

    const result = await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
    expect(harness.reader.readCreditExposure).toHaveBeenCalledTimes(1);
    expect(harness.reader.readExchangeRate).not.toHaveBeenCalled();
    expect(harness.reader.readQuotationTotals).not.toHaveBeenCalled();
    expect(noticeAudit(result).outcome).toBe('no_credit_account');
  });

  it('writes a note for an account with a zero limit', async () => {
    const harness = buildHarness({
      exposure: [{
        ...EXPOSURE_ROW,
        CreditLimitIsZero: true,
        CreditLimitAmount: '0.0000',
        StaticCreditExposureAmount: '0.0000',
        DynamicCreditExposureAmount: '0.0000',
      }],
    });

    await run(harness);

    expect(harness.notify).toHaveBeenCalledTimes(1);
    expect(harness.notify.mock.calls[0][0].body).toContain('Límite de crédito: USD 0.00');
  });

  it('skips an ambiguous exposure (more than one row) without summing', async () => {
    const harness = buildHarness({ exposure: [EXPOSURE_ROW, EXPOSURE_ROW] });

    const result = await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
    expect(noticeAudit(result)).toMatchObject({ outcome: 'ambiguous_exposure', rows: 2 });
  });

  it('converts another currency with the latest SAP rate and puts the rate and date in the note', async () => {
    const harness = buildHarness({
      created: { ...CREATED, TotalNetAmount: '72300.00', TransactionCurrency: 'DOP' },
      rate: { AbsoluteExchangeRate: '60.25000', ExchangeRateEffectiveDate: '2026-07-28T00:00:00' },
    });

    const result = await run(harness);

    expect(harness.reader.readExchangeRate).toHaveBeenCalledTimes(1);
    expect(harness.reader.readExchangeRate).toHaveBeenCalledWith({ sourceCurrency: 'DOP', targetCurrency: 'USD' });
    const { body } = harness.notify.mock.calls[0][0];
    expect(body).toContain('Monto de la cotización (sin impuestos): USD 1,200.00');
    expect(body).toContain('El monto original es DOP 72,300.00; se convirtió a USD con la tasa de SAP de 60.25 DOP por 1 USD, vigente al 2026-07-28.');
    expect(noticeAudit(result)).toMatchObject({
      outcome: 'notified',
      segmentCurrency: 'USD',
      currency: 'DOP',
      exchangeRate: 60.25,
      exchangeRateDate: '2026-07-28',
    });
  });

  it.each([
    ['no row', null],
    ['an unusable rate', { AbsoluteExchangeRate: '0', ExchangeRateEffectiveDate: '2026-07-28T00:00:00' }],
  ])('does not compute and writes no note with %s', async (_name, rate) => {
    const harness = buildHarness({
      created: { ...CREATED, TotalNetAmount: '72300.00', TransactionCurrency: 'DOP' },
      rate,
    });

    const result = await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
    expect(harness.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ dealId: 'deal-1' }));
    expect(noticeAudit(result)).toMatchObject({ outcome: 'exchange_rate_unavailable', currency: 'DOP' });
  });

  it('keeps the quotation valid and the event successful when the exposure read fails', async () => {
    const harness = buildHarness({ exposureError: new Error('SAP exposure down') });

    const result = await run(harness);

    expect(result).toMatchObject({ cardCode: '100053', dealId: 'deal-1' });
    expect(harness.create).toHaveBeenCalledTimes(1);
    expect(harness.afterSap).toHaveBeenCalledTimes(1);
    expect(harness.notify).not.toHaveBeenCalled();
    expect(harness.logger.error).toHaveBeenCalledWith(expect.objectContaining({ error: 'SAP exposure down' }));
    expect(noticeAudit(result)).toMatchObject({
      outcome: 'failed',
      stage: 'exposure',
      error: 'SAP exposure down',
      totalCreditCheckStatus: '',
    });
  });

  it('keeps the quotation valid when the exchange rate read fails', async () => {
    const harness = buildHarness({
      created: { ...CREATED, TransactionCurrency: 'DOP' },
      rateError: new Error('rate down'),
    });

    const result = await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
    expect(noticeAudit(result)).toMatchObject({ outcome: 'failed', stage: 'exchange_rate' });
  });

  it('keeps the quotation valid when the note cannot be created', async () => {
    const harness = buildHarness({ noteResult: { written: false, reason: 'error', error: 'hubspot down' } });

    const result = await run(harness);

    expect(result).toMatchObject({ dealId: 'deal-1' });
    expect(harness.afterSap).toHaveBeenCalledTimes(1);
    // The real notifier logs the HubSpot error itself (see creditLimitNoticeNotifier.test.js).
    expect(noticeAudit(result)).toMatchObject({ outcome: 'note_not_written', noteWritten: false, noteReason: 'error' });
  });

  it('does not fail the event even when the notifier itself throws', async () => {
    const harness = buildHarness({ noteResult: new Error('unexpected') });

    const result = await run(harness);

    expect(result).toMatchObject({ dealId: 'deal-1' });
    expect(harness.afterSap).toHaveBeenCalledTimes(1);
    expect(noticeAudit(result)).toMatchObject({ outcome: 'failed', stage: 'note', error: 'unexpected' });
  });

  it('records a disabled-notes tenant as note_not_written without logging an error', async () => {
    const harness = buildHarness({ noteResult: { written: false, reason: 'notes_disabled' } });

    const result = await run(harness);

    expect(noticeAudit(result)).toMatchObject({ outcome: 'note_not_written', noteReason: 'notes_disabled' });
    expect(harness.logger.error).not.toHaveBeenCalled();
  });

  describe('amount missing from the create response', () => {
    const lean = { DocumentNumber: 'TD10007321', DocumentLines: [] };

    it('reads the quotation ONCE and uses its amount, currency and credit check status', async () => {
      const harness = buildHarness({
        created: lean,
        totals: { TotalNetAmount: '1200.00', TransactionCurrency: 'USD', TotalCreditCheckStatus: 'A' },
      });

      const result = await run(harness);

      expect(harness.reader.readQuotationTotals).toHaveBeenCalledTimes(1);
      expect(harness.reader.readQuotationTotals).toHaveBeenCalledWith({ quotationId: 'TD10007321' });
      expect(harness.notify).toHaveBeenCalledTimes(1);
      expect(noticeAudit(result)).toMatchObject({
        totalCreditCheckStatus: 'A',
        totalCreditCheckStatusSource: 'quotation_read',
      });
    });

    it('reads the quotation when only the currency is missing', async () => {
      const harness = buildHarness({
        created: { ...CREATED, TransactionCurrency: undefined },
        totals: { TotalNetAmount: '1200.00', TransactionCurrency: 'USD' },
      });

      await run(harness);

      expect(harness.reader.readQuotationTotals).toHaveBeenCalledTimes(1);
    });

    it('does not read the quotation for a customer without credit account', async () => {
      const harness = buildHarness({ created: lean, exposure: [] });

      await run(harness);

      expect(harness.reader.readQuotationTotals).not.toHaveBeenCalled();
    });

    it('records amount_unavailable when the read still has no amount', async () => {
      const harness = buildHarness({ created: lean, totals: { TransactionCurrency: 'USD' } });

      const result = await run(harness);

      expect(harness.notify).not.toHaveBeenCalled();
      expect(noticeAudit(result).outcome).toBe('amount_unavailable');
    });

    it('keeps the quotation valid when the quotation read fails', async () => {
      const harness = buildHarness({ created: lean, totalsError: new Error('read failed') });

      const result = await run(harness);

      expect(harness.notify).not.toHaveBeenCalled();
      expect(harness.afterSap).toHaveBeenCalledTimes(1);
      expect(noticeAudit(result)).toMatchObject({ outcome: 'failed', stage: 'quotation_read' });
    });
  });

  describe('TotalCreditCheckStatus in the audit', () => {
    it('marks it as missing when the create response has no such field and no read was needed', async () => {
      const { TotalCreditCheckStatus: _omitted, ...withoutStatus } = CREATED;
      const harness = buildHarness({ created: withoutStatus });

      const result = await run(harness);

      expect(harness.reader.readQuotationTotals).not.toHaveBeenCalled();
      expect(noticeAudit(result)).toMatchObject({
        totalCreditCheckStatus: null,
        totalCreditCheckStatusSource: 'not_in_create_response',
      });
    });

    it('is recorded even when nothing else is done (no credit account)', async () => {
      const harness = buildHarness({ exposure: [], created: { ...CREATED, TotalCreditCheckStatus: 'B' } });

      const result = await run(harness);

      expect(noticeAudit(result)).toMatchObject({
        outcome: 'no_credit_account',
        totalCreditCheckStatus: 'B',
        totalCreditCheckStatusSource: 'create_response',
      });
    });
  });

  describe('options that keep it off', () => {
    it('makes no SAP call, no note and no audit entry when the option is off', async () => {
      const harness = buildHarness({ config: {} });

      const result = await run(harness);

      expect(harness.reader.readCreditExposure).not.toHaveBeenCalled();
      expect(harness.reader.readExchangeRate).not.toHaveBeenCalled();
      expect(harness.reader.readQuotationTotals).not.toHaveBeenCalled();
      expect(harness.notify).not.toHaveBeenCalled();
      expect(result.sapAudit.auditTrail.response_SAP).not.toHaveProperty('creditLimitNotice');
      expect(harness.order).toEqual(['link', 'updateAfterSap']);
    });

    it('does nothing for Business One even if the block is present', async () => {
      const harness = buildHarness({ sapFlavor: 'B1' });

      const result = await run(harness);

      expect(harness.reader.readCreditExposure).not.toHaveBeenCalled();
      expect(harness.notify).not.toHaveBeenCalled();
      expect(result.sapAudit.auditTrail.response_SAP).not.toHaveProperty('creditLimitNotice');
    });

    it('does not check and warns when the option is on without a segment', async () => {
      const harness = buildHarness({ config: { creditLimitNotice: { enabled: true, creditSegment: null } } });

      const result = await run(harness);

      expect(harness.reader.readCreditExposure).not.toHaveBeenCalled();
      expect(harness.notify).not.toHaveBeenCalled();
      expect(harness.logger.warn).toHaveBeenCalledWith(expect.objectContaining({
        msg: expect.stringContaining('creditSegment'),
      }));
      expect(noticeAudit(result)).toMatchObject({ outcome: 'skipped_no_segment' });
    });

    it('skips with a warning when the reader or the notifier is not wired', async () => {
      const noReader = await run(buildHarness({ withReader: false }));
      const noNotifier = await run(buildHarness({ withNotifier: false }));

      expect(noticeAudit(noReader).outcome).toBe('skipped_not_wired');
      expect(noticeAudit(noNotifier).outcome).toBe('skipped_not_wired');
    });
  });

  describe('retries', () => {
    it('writes only ONE note when the event is retried after the write-back failed', async () => {
      const harness = buildHarness({
        updateAfterSap: jest.fn().mockRejectedValue(new Error('hubspot write-back failed')),
      });

      await expect(run(harness)).rejects.toThrow('hubspot write-back failed');
      expect(harness.notify).toHaveBeenCalledTimes(1);

      // The retry finds the link the first attempt saved and returns before creating anything.
      harness.findByDeal.mockResolvedValue({ cardCode: '100053', sapDocEntry: null, sapDocNum: null });
      const retried = await run(harness);

      expect(retried.sapAudit.auditTrail.skipped).toMatchObject({ reason: 'quotation_already_exists' });
      expect(harness.createQuotation).toHaveBeenCalledTimes(1);
      expect(harness.notify).toHaveBeenCalledTimes(1);
      expect(harness.reader.readCreditExposure).toHaveBeenCalledTimes(1);
    });

    it('does not run the notice at all when the quotation already exists', async () => {
      const harness = buildHarness({ existingLink: { cardCode: '100053', sapDocEntry: 1, sapDocNum: 1 } });

      await run(harness);

      expect(harness.createQuotation).not.toHaveBeenCalled();
      expect(harness.reader.readCreditExposure).not.toHaveBeenCalled();
      expect(harness.notify).not.toHaveBeenCalled();
    });

    it('keeps the audit of the notice on a failed event', async () => {
      const harness = buildHarness({
        updateAfterSap: jest.fn().mockRejectedValue(new Error('hubspot write-back failed')),
      });

      const error = await run(harness).catch((caught) => caught);

      expect(error.sapAudit.auditTrail.response_SAP.creditLimitNotice).toMatchObject({ outcome: 'notified' });
    });
  });
});
