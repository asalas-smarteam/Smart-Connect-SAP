import { jest } from '@jest/globals';
import ProcessHubspotCreateQuotation from '../../../src/application/use-cases/ProcessHubspotCreateQuotation.js';

const S4_CONFIG = {
  quotationType: 'AGN',
  salesOrganization: 'ORG1',
  distributionChannel: 'CH',
  division: 'DIV',
  salesPersonPartnerFunction: null,
  priceConditionType: 'ZPR0',
  priceFloorNotice: { enabled: true, maxDiscountPercent: 10, maxDiscountPercentBySalesOrganization: {} },
};
const CREATED = { DocEntry: null, DocNum: null, DocumentNumber: 'TD10007321', DocumentLines: [] };
const NOW = new Date('2026-12-26T10:00:00Z');

const event = {
  _id: 'event-1',
  eventType: 'createQuotation',
  payload: {
    portalId: '1',
    deal: { hs_object_id: 'deal-1' },
    company: { name: 'Acme', hs_object_id: 'c1' },
    line_items: [{ hubspot_id: 'li-1', name: 'Product A', hs_sku: 'A01', quantity: '60', price: '1' }],
  },
};
const tenantModels = { WebhookEvent: {}, SapDocumentLink: {} };

const scaleRow = (line, quantity, rate) => ({
  sequentialNumber: '01',
  scaleLine: String(line),
  scaleQuantity: String(quantity),
  scaleQuantityUnit: 'KG',
  scaleAmount: '0.00',
  scaleAmountCurrency: null,
  rateValue: String(rate),
  conditionCurrency: 'USD',
});
const SCALE = {
  pricingScaleType: 'A',
  pricingScaleBasis: 'C',
  scaleQuantityUnit: 'KG',
  conditionCurrency: 'USD',
  rows: [scaleRow(7, 100, 2), scaleRow(1, 10, 3), scaleRow(4, 50, 2.5)],
};
// Header price 4 USD per KG; the tier of quantity 60 is 2.5 USD.
const entry = (extra = {}) => ({
  price: 4, currency: 'USD', conditionQuantity: 1, conditionQuantityUnit: 'KG', ...extra,
});
const sentItem = ({ rate, currency, quantity = '60' }) => ({
  Material: 'A01',
  RequestedQuantity: quantity,
  to_PricingElement: [{ ConditionType: 'ZPR0', ConditionRateValue: String(rate), ConditionCurrency: currency }],
});

function build({
  listPrice = entry(),
  priceListOptions = null,
  items = [sentItem({ rate: 100, currency: 'USD' })],
  currency = 'USD',
  rateRows = { DOP: { AbsoluteExchangeRate: '60', ExchangeRateEffectiveDate: '2026-12-24T00:00:00' } },
  rateError = null,
  withRateReader = true,
} = {}) {
  const resolver = {
    resolveListPrices: jest.fn(async () => ({
      listPricesByMaterial: { A01: listPrice },
      warnings: [],
      ...(priceListOptions ? { priceListOptions } : {}),
    })),
  };
  const exchangeRateReader = {
    readExchangeRate: jest.fn(async ({ sourceCurrency }) => {
      if (rateError) throw rateError;
      return rateRows[sourceCurrency] ?? null;
    }),
  };
  const notify = jest.fn(async () => ({ written: true, reason: null }));
  const logger = {
    warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn(),
  };
  const useCase = new ProcessHubspotCreateQuotation({
    runtimeRepository: {
      resolveRuntimeContext: jest.fn().mockResolvedValue({
        mappings: { productMappings: [], dealMappings: [], dealOrdersQuotationsMappings: [] },
        sapConfig: {},
        hubspotCredentials: { _id: 'cred-1', clientConfigId: 'cfg-1' },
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
    hubspotWebhookAdapter: { updateAfterSap: jest.fn().mockResolvedValue({}) },
    webhookReferenceRepository: { persistReferences: jest.fn() },
    sapDocumentLinkRepository: { findByDeal: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({}) },
    salesDocumentConfigRepository: { getSalesDocumentConfig: async () => S4_CONFIG },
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
      salesDocumentBuilder: { buildQuotationPayload: () => ({ TransactionCurrency: currency, to_Item: items }) },
      salesDocumentAdapter: { createQuotation: jest.fn().mockResolvedValue(CREATED) },
      quotationUnitResolver: resolver,
      ...(withRateReader ? { exchangeRateReader } : {}),
    }),
    notifyPriceFloorNotice: notify,
    dateProvider: () => NOW,
    buildWebhookSyncErrorEntry: jest.fn((e) => e),
    buildErrorResponseSnapshot: jest.fn((error) => ({ message: error.message })),
    buildWebhookSapAudit: jest.fn((auditTrail) => ({ auditTrail })),
    logger,
  });

  return {
    useCase, resolver, exchangeRateReader, notify, logger,
  };
}

const run = (harness) => harness.useCase.execute({ event, tenantModels, tenantKey: 'tenant-a' });
const floorAudit = (result) => result.sapAudit.auditTrail.response_SAP.priceFloorNotice;
const SCALES = { quantityScales: true, currencyConversion: null };
const CONVERSION = { quantityScales: false, currencyConversion: { enabled: true, maxRateAgeDays: null } };
const BOTH = { quantityScales: true, currencyConversion: { enabled: true, maxRateAgeDays: null } };

describe('price floor notice: options off (as before)', () => {
  it('reads no rate, ignores a scale on the entry and skips a list price in another currency', async () => {
    const harness = build({
      listPrice: entry({ scale: SCALE, conditionRecord: 'R1' }),
      items: [sentItem({ rate: 100, currency: 'DOP' })],
      currency: 'DOP',
    });

    const result = await run(harness);

    expect(harness.exchangeRateReader.readExchangeRate).not.toHaveBeenCalled();
    expect(harness.notify).not.toHaveBeenCalled();
    expect(floorAudit(result)).toMatchObject({ outcome: 'within_floor' });
    expect(floorAudit(result)).not.toHaveProperty('listPriceAdjustments');
  });
});

describe('price floor notice with quantityScales on', () => {
  it('compares against the tier of the line quantity (minimum 2.25 for tier 2.5, not 3.6 for the header 4)', async () => {
    // Quantity 60 -> tier 2.5 USD -> minimum 2.25; the line is sent at 2.30: within floor.
    const harness = build({
      listPrice: entry({ scale: SCALE, conditionRecord: 'R1' }),
      priceListOptions: SCALES,
      items: [sentItem({ rate: 2.3, currency: 'USD' })],
    });

    const result = await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
    expect(floorAudit(result)).toMatchObject({
      outcome: 'within_floor',
      listPriceAdjustments: [{ material: 'A01', scaleReason: 'tier_applied' }],
    });
  });

  it('warns when the price is below the tier minimum', async () => {
    const harness = build({
      listPrice: entry({ scale: SCALE, conditionRecord: 'R1' }),
      priceListOptions: SCALES,
      items: [sentItem({ rate: 2.2, currency: 'USD' })],
    });

    const result = await run(harness);

    expect(harness.notify).toHaveBeenCalledTimes(1);
    expect(harness.notify.mock.calls[0][0].body).toContain('Precio: USD 2.20 | Mínimo: USD 2.25 | Diferencia: USD 0.05');
    expect(floorAudit(result).belowMinimum).toEqual([
      { material: 'A01', currency: 'USD', price: '2.20', minimum: '2.25', difference: '0.05' },
    ]);
  });

  it('below the first tier falls back to the header price', async () => {
    const harness = build({
      listPrice: entry({ scale: SCALE, conditionRecord: 'R1' }),
      priceListOptions: SCALES,
      items: [sentItem({ rate: 3.5, currency: 'USD', quantity: '5' })],
    });

    const result = await run(harness);

    // Header 4 USD -> minimum 3.60; 3.50 is below it.
    expect(harness.notify).toHaveBeenCalledTimes(1);
    expect(floorAudit(result).listPriceAdjustments[0].scaleReason).toBe('below_first_tier');
  });

  it('a failed scale read falls back to the header price and logs the reason', async () => {
    const harness = build({
      listPrice: entry({ conditionRecord: 'R1', scaleReason: 'scale_read_failed' }),
      priceListOptions: SCALES,
      items: [sentItem({ rate: 3.5, currency: 'USD' })],
    });

    await run(harness);

    expect(harness.notify).toHaveBeenCalledTimes(1);
    expect(harness.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ reason: 'scale_read_failed' }));
  });
});

describe('price floor notice with currencyConversion on', () => {
  it('converts the list price to the line currency before comparing (4 USD = 240 DOP, minimum 216)', async () => {
    const harness = build({
      priceListOptions: CONVERSION,
      items: [sentItem({ rate: 200, currency: 'DOP' })],
      currency: 'DOP',
    });

    const result = await run(harness);

    expect(harness.exchangeRateReader.readExchangeRate).toHaveBeenCalledWith({ sourceCurrency: 'DOP', targetCurrency: 'USD' });
    expect(harness.notify).toHaveBeenCalledTimes(1);
    expect(harness.notify.mock.calls[0][0].body)
      .toContain('Precio: DOP 200.00 | Mínimo: DOP 216.00 | Diferencia: DOP 16.00');
    expect(floorAudit(result).listPriceAdjustments[0].conversion).toMatchObject({ fromCurrency: 'USD', toCurrency: 'DOP' });
  });

  it('a price above the converted minimum raises no warning', async () => {
    const harness = build({
      priceListOptions: CONVERSION, items: [sentItem({ rate: 230, currency: 'DOP' })], currency: 'DOP',
    });

    const result = await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
    expect(floorAudit(result).outcome).toBe('within_floor');
  });

  it.each([
    ['SAP has no rate', { rateRows: {} }],
    ['the rate is invalid', { rateRows: { DOP: { AbsoluteExchangeRate: '0', ExchangeRateEffectiveDate: '2026-12-24T00:00:00' } } }],
    ['the rate read throws', { rateError: new Error('boom') }],
    ['no rate reader is wired', { withRateReader: false }],
  ])('%s: the line is not compared, no warning, and it is logged', async (_label, options) => {
    const harness = build({
      priceListOptions: CONVERSION, items: [sentItem({ rate: 1, currency: 'DOP' })], currency: 'DOP', ...options,
    });

    const result = await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
    expect(floorAudit(result)).toMatchObject({ outcome: 'within_floor' });
    expect(harness.logger.warn).toHaveBeenCalledWith(expect.objectContaining({
      msg: expect.stringContaining('S/4 price floor notice'),
    }));
  });

  it('a stale rate (older than maxRateAgeDays) is treated as no rate', async () => {
    const harness = build({
      priceListOptions: { quantityScales: false, currencyConversion: { enabled: true, maxRateAgeDays: 1 } },
      items: [sentItem({ rate: 1, currency: 'DOP' })],
      currency: 'DOP',
    });

    const result = await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
    expect(floorAudit(result).listPriceAdjustments[0]).toMatchObject({ skipped: 'no_usable_exchange_rate' });
    expect(harness.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ reason: 'no_usable_exchange_rate', maxRateAgeDays: 1 }));
  });

  it('a list price already in the line currency reads no rate', async () => {
    const harness = build({
      listPrice: entry({ currency: 'DOP', price: 240 }),
      priceListOptions: CONVERSION,
      items: [sentItem({ rate: 200, currency: 'DOP' })],
      currency: 'DOP',
    });

    await run(harness);

    expect(harness.exchangeRateReader.readExchangeRate).not.toHaveBeenCalled();
    expect(harness.notify).toHaveBeenCalledTimes(1);
  });
});

describe('price floor notice with quantityScales AND currencyConversion on', () => {
  it('tier first, conversion second, then the maximum discount (2.5 USD x 60 = 150 DOP, minimum 135)', async () => {
    const harness = build({
      listPrice: entry({ scale: SCALE, conditionRecord: 'R1' }),
      priceListOptions: BOTH,
      items: [sentItem({ rate: 130, currency: 'DOP' })],
      currency: 'DOP',
    });

    const result = await run(harness);

    // Header 4 USD would give a minimum of 216 DOP; the tier gives 135 DOP.
    expect(harness.notify).toHaveBeenCalledTimes(1);
    expect(harness.notify.mock.calls[0][0].body)
      .toContain('Precio: DOP 130.00 | Mínimo: DOP 135.00 | Diferencia: DOP 5.00');
    expect(floorAudit(result).listPriceAdjustments[0]).toMatchObject({
      scaleReason: 'tier_applied', conversion: { multiplier: 60 },
    });
  });

  it('a price between the tier minimum and the header minimum is NOT a violation', async () => {
    const harness = build({
      listPrice: entry({ scale: SCALE, conditionRecord: 'R1' }),
      priceListOptions: BOTH,
      items: [sentItem({ rate: 140, currency: 'DOP' })],
      currency: 'DOP',
    });

    await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
  });

  it('no usable rate: the line is not compared even with a valid tier', async () => {
    const harness = build({
      listPrice: entry({ scale: SCALE, conditionRecord: 'R1' }),
      priceListOptions: BOTH,
      items: [sentItem({ rate: 1, currency: 'DOP' })],
      currency: 'DOP',
      rateRows: {},
    });

    await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
  });
});
