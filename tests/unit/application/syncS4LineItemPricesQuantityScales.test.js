import { jest } from '@jest/globals';
import SyncS4LineItemPricesByPriceList from '../../../src/application/use-cases/SyncS4LineItemPricesByPriceList.js';
import { createSapCallRecorder } from '../../../src/infrastructure/sap/sapCallRecorder.js';
import { buildS4QuotationPayload } from '../../../src/domain/orders/s4-sales-document-builder.service.js';

const AREA_ROW = {
  Customer: 'C1', SalesOrganization: 'P100', DistributionChannel: '01', Division: 'SC', PriceListType: 'ZC',
};
const SCALES_ON = { enabled: true };

function candidate(overrides = {}) {
  return {
    conditionRecord: '1',
    conditionTable: '502',
    priceListType: 'ZC',
    conditionRateValue: 3,
    conditionCurrency: 'USD',
    conditionQuantity: 1,
    conditionQuantityUnit: 'KG',
    conditionIsDeleted: false,
    ...overrides,
  };
}

function scaleRow(line, quantity, rate, overrides = {}) {
  return {
    sequentialNumber: '01',
    scaleLine: String(line),
    scaleQuantity: String(quantity),
    scaleQuantityUnit: 'KG',
    scaleAmount: '0.00',
    scaleAmountCurrency: null,
    rateValue: String(rate),
    conditionCurrency: 'USD',
    ...overrides,
  };
}

function scale(overrides = {}) {
  return {
    conditionRecord: '1',
    pricingScaleType: 'A',
    pricingScaleBasis: 'C',
    scaleQuantityUnit: 'KG',
    scaleAmountCurrency: null,
    conditionCurrency: 'USD',
    // Line numbers 1, 4, 7 on purpose, and out of order.
    rows: [scaleRow(7, 100, 2), scaleRow(1, 10, 3), scaleRow(4, 50, 2.5)],
    ...overrides,
  };
}

const RATE_ROWS = { DOP: { AbsoluteExchangeRate: '60', ExchangeRateEffectiveDate: '2026-12-24T00:00:00' } };

function build({
  quantityScales = SCALES_ON,
  currencyConversion = null,
  candidates = [candidate()],
  scaleResult = scale(),
  scaleError = null,
  record = null,
  preserveQuantity = false,
  lineItemsRecord = null,
} = {}) {
  const fetchScale = jest.fn(async () => {
    if (scaleError) {
      throw scaleError;
    }

    return scaleResult;
  });
  const readExchangeRate = jest.fn(async ({ sourceCurrency }) => RATE_ROWS[sourceCurrency] ?? null);
  const hubspotPriceClient = {
    getAccessToken: async () => 'token',
    readLineItems: jest.fn(async () => ({
      lineItems: [{ id: '1', itemCode: 'MAT1', properties: record ?? lineItemsRecord }],
      failures: [],
    })),
    updateLineItems: jest.fn(async () => ({ payload: {}, response: { results: [{ id: '1' }] } })),
    updateDealAmount: jest.fn(async () => ({ payload: {}, response: {} })),
  };
  const logger = {
    warn: jest.fn(), info: jest.fn(), debug: jest.fn(),
  };
  const useCase = new SyncS4LineItemPricesByPriceList({
    credentialRepository: {
      resolveS4PriceListConfig: jest.fn(async () => ({
        conditionType: 'ZPR0',
        currencyProperty: 'cur',
        defaultPriceListType: 'ZA',
        defaultPriceListBySalesArea: {},
        ...(preserveQuantity ? { preserveQuantity: true } : {}),
        ...(quantityScales ? { quantityScales } : {}),
        ...(currencyConversion ? { currencyConversion } : {}),
        ...(record ? { sapPriceProperty: 'sap_price' } : {}),
      })),
      resolveHubspotCredentials: jest.fn(async () => ({})),
      resolveSapCredentials: jest.fn(async () => ({ serviceLayerBaseUrl: 'https://sap' })),
    },
    createPriceListClient: () => ({
      fetchCustomerSalesAreas: async () => [AREA_ROW],
      fetchConditionCandidates: async () => candidates,
      fetchScale,
    }),
    createExchangeRateReader: () => ({ readExchangeRate }),
    hubspotPriceClient,
    buildErrorResponseSnapshot: (error) => ({ message: error.message }),
    buildWebhookSyncErrorEntry: (entry) => entry,
    buildLineItemPriceAudit: (trail) => trail,
    createSapCallRecorder,
    notifyLineItemPriceOutcome: jest.fn(async () => true),
    dateProvider: () => new Date('2026-12-26T10:00:00.000Z'),
    listWritableLineItemPropertyNames: async () => new Set(['sap_price']),
    logger,
  });

  return {
    useCase, fetchScale, readExchangeRate, hubspotPriceClient, logger,
  };
}

const CONTEXT = { tenantModels: {}, tenant: {}, tenantKey: 'tenant-a' };
const payload = (quantity = 1, extra = {}, lineItems = [{ id: '1', itemCode: 'MAT1', quantity }]) => ({
  dealId: '77', customer: 'C1', salesOrganization: 'p100', distributionChannel: '01', dealCurrency: 'usd', lineItems, ...extra,
});
const written = (client) => client.updateLineItems.mock.calls[0][0].enrichedLineItems;
const priceFor = async (quantity, options = {}) => {
  const harness = build(options);
  await harness.useCase.execute(payload(quantity, options.payloadExtra ?? {}), CONTEXT);

  return { ...harness, line: written(harness.hubspotPriceClient)[0] };
};

describe('quantityScales OFF (default): no scale is ever read', () => {
  it.each([null, { enabled: false }])('never calls the scale read and keeps the header price (%j)', async (quantityScales) => {
    const { fetchScale, line } = await priceFor(500, { quantityScales });

    expect(fetchScale).not.toHaveBeenCalled();
    expect(line).toMatchObject({ Price: 3 });
    expect(line).not.toHaveProperty('quantityScale');
  });
});

describe('quantityScales ON: tier by quantity', () => {
  it.each([
    [9, 3, 'below_first_tier'],
    [10, 3, 'tier_applied'],
    [11, 3, 'tier_applied'],
    [49.9, 3, 'tier_applied'],
    [50, 2.5, 'tier_applied'],
    [99, 2.5, 'tier_applied'],
    [100, 2, 'tier_applied'],
    [5000, 2, 'tier_applied'],
  ])('quantity %s costs %s (%s)', async (quantity, price, reason) => {
    const { line } = await priceFor(quantity);

    expect(line).toMatchObject({ Price: price, quantity, lineTotal: Math.round(price * quantity * 100) / 100 });
    expect(line.quantityScale.reason).toBe(reason);
    expect(line.quantityScale.applied).toBe(reason === 'tier_applied');
  });

  it('a single tier works', async () => {
    const { line } = await priceFor(31, { scaleResult: scale({ rows: [scaleRow(1, 31, 2.61)] }) });

    expect(line).toMatchObject({ Price: 2.61 });
    expect(line.quantityScale).toMatchObject({ applied: true, thresholdQuantity: 31, unit: 'KG', rate: 2.61 });
  });

  it('keeps the per-N-units semantics (rate per 1000 KG is a unit price per KG)', async () => {
    const { line } = await priceFor(60, {
      candidates: [candidate({ conditionRateValue: 3000, conditionQuantity: 1000 })],
      scaleResult: scale({ rows: [scaleRow(1, 10, 3000), scaleRow(2, 50, 2500)] }),
    });

    expect(line.Price).toBe(2.5);
  });

  it('reads the scale once per record however many lines use it', async () => {
    const harness = build();
    const lines = [
      { id: '1', itemCode: 'MAT1', quantity: 10 },
      { id: '2', itemCode: 'MAT1', quantity: 60 },
      { id: '3', itemCode: 'MAT1', quantity: 200 },
    ];

    await harness.useCase.execute(payload(1, {}, lines), CONTEXT);

    expect(harness.fetchScale).toHaveBeenCalledTimes(1);
    expect(harness.fetchScale).toHaveBeenCalledWith({ conditionRecord: '1' });
    expect(written(harness.hubspotPriceClient).map((line) => line.Price)).toEqual([3, 2.5, 2]);
  });

  it('the selected record is unchanged: only its price is replaced', async () => {
    const { line } = await priceFor(60);

    expect(line).toMatchObject({
      conditionRecord: '1', priceListType: 'ZC', priceSource: 'customerPriceList', Currency: 'USD', conditionQuantityUnit: 'KG',
    });
  });

  it('records the scale read in the SAP call audit', async () => {
    const { useCase } = build();
    const result = await useCase.execute(payload(60), CONTEXT);

    expect(result.audit.calls.some((call) => call.path.endsWith('/A_SlsPrcgCndnRecordScale') && call.ok === true)).toBe(true);
  });
});

describe('quantityScales ON: a quantity change recalculates', () => {
  it('the same line gets the price of its new quantity on the next event', async () => {
    const first = await priceFor(10);
    const second = await priceFor(120);

    expect(first.line).toMatchObject({ quantity: 10, Price: 3 });
    expect(second.line).toMatchObject({ quantity: 120, Price: 2 });
  });

  it('with the stored SAP price equal to the previous tier price the line is not treated as manual', async () => {
    const { line } = await priceFor(120, { record: { price: '3', sap_price: '3' } });

    expect(line).toMatchObject({ Price: 2 });
    expect(line).not.toHaveProperty('keepPrice');
    expect(line.additionalProperties.sap_price).toBe('2');
  });

  it('with preserveQuantity the seller quantity picks the tier, and 0 is below the first tier', async () => {
    const big = await priceFor('75', { preserveQuantity: true });
    const zero = await priceFor('0', { preserveQuantity: true });

    expect(big.line).toMatchObject({ Price: 2.5, keepQuantity: true });
    expect(zero.line).toMatchObject({ Price: 3 });
  });
});

describe('quantityScales ON: fallbacks keep today\'s price and never break the sync', () => {
  const cases = [
    ['value scale', scale({ rows: [scaleRow(1, 10, 3, { scaleAmount: '500.00', scaleAmountCurrency: 'USD' })] }), 'scale_value_based'],
    ['to-scale', scale({ pricingScaleType: 'B' }), 'scale_type_unsupported'],
    ['wrong basis', scale({ pricingScaleBasis: 'A' }), 'scale_basis_unsupported'],
    ['unit mismatch', scale({ scaleQuantityUnit: 'TS', rows: [scaleRow(1, 10, 1, { scaleQuantityUnit: 'TS' })] }), 'scale_unit_mismatch'],
    ['duplicate thresholds', scale({ rows: [scaleRow(1, 10, 3), scaleRow(2, 10, 2)] }), 'scale_thresholds_not_increasing'],
    ['invalid rate', scale({ rows: [scaleRow(1, 10, 0)] }), 'scale_invalid_row'],
    ['record not found', null, 'scale_record_not_found'],
  ];

  it.each(cases)('%s: header price and a warning with the reason', async (_label, scaleResult, reason) => {
    const { line, logger } = await priceFor(500, { scaleResult });

    expect(line).toMatchObject({ Price: 3 });
    expect(line.quantityScale).toEqual({ applied: false, reason });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ reason }));
  });

  it('no scale in SAP (the normal case): header price, debug log only, no warning', async () => {
    const { line, logger } = await priceFor(500, {
      scaleResult: scale({ pricingScaleType: 'A', pricingScaleBasis: null, rows: [] }),
    });

    expect(line).toMatchObject({ Price: 3 });
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(expect.objectContaining({ reason: 'no_scale' }));
  });

  it('below the first tier logs the reason at info level', async () => {
    const { logger } = await priceFor(1);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ reason: 'below_first_tier' }));
  });

  it('the scale read throws: header price, one warning, the sync completes', async () => {
    const harness = build({ scaleError: new Error('boom') });
    const lines = [{ id: '1', itemCode: 'MAT1', quantity: 60 }, { id: '2', itemCode: 'MAT1', quantity: 70 }];

    await harness.useCase.execute(payload(1, {}, lines), CONTEXT);

    expect(written(harness.hubspotPriceClient).map((line) => line.Price)).toEqual([3, 3]);
    expect(harness.fetchScale).toHaveBeenCalledTimes(1);
    expect(harness.logger.warn).toHaveBeenCalledTimes(1);
    expect(harness.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'scale_read_failed', error: 'boom' })
    );
  });

  it('a price client without fetchScale degrades the same way', async () => {
    const harness = build();
    harness.useCase.createPriceListClient = () => ({
      fetchCustomerSalesAreas: async () => [AREA_ROW],
      fetchConditionCandidates: async () => [candidate()],
    });

    await harness.useCase.execute(payload(60), CONTEXT);

    expect(written(harness.hubspotPriceClient)[0].Price).toBe(3);
  });
});

describe('quantityScales ON: seller price and priceUnit', () => {
  it('a price typed by the seller is kept, and the tier price is stored as the SAP price', async () => {
    const { line } = await priceFor(120, { record: { price: '5', sap_price: '3' } });

    expect(line).toMatchObject({ Price: 5, keepPrice: true, sapPrice: 2 });
    expect(line.additionalProperties.sap_price).toBe('2');
  });

  it('priceUnit (quotation): the tier unit price is sent per the unit of the record', async () => {
    const { line } = await priceFor(60, {
      candidates: [candidate({ conditionRateValue: 3000, conditionQuantity: 1000 })],
      scaleResult: scale({ rows: [scaleRow(1, 10, 3000), scaleRow(2, 50, 2500)] }),
    });
    const quotation = buildS4QuotationPayload({
      soldToParty: 'C1',
      lineItems: [{ hubspot_id: '1', hs_sku: line.itemCode, quantity: String(line.quantity), price: String(line.Price) }],
      productMappings: [
        { sourceField: 'ItemCode', targetField: 'hs_sku' },
        { sourceField: 'Quantity', targetField: 'quantity' },
      ],
      mappedDealFields: { TransactionCurrency: 'USD' },
      salesDocumentConfig: {
        quotationType: 'AGN', salesOrganization: 'P100', distributionChannel: '01', division: '00', priceConditionType: 'ZPR0',
      },
      unitContext: { unitOptions: { priceUnit: true, quantityUnit: false }, unitsByMaterial: { MAT1: 'KG' } },
    });

    expect(quotation.TransactionCurrency).toBe('USD');
    expect(quotation.to_Item[0].to_PricingElement).toEqual([{
      ConditionType: 'ZPR0',
      ConditionRateValue: '2.5',
      ConditionCurrency: 'USD',
      ConditionQuantity: '1',
      ConditionQuantityUnit: 'KG',
    }]);
  });
});

describe('quantityScales ON with currencyConversion: tier first, conversion second', () => {
  it('converts the tier price, not the header price', async () => {
    const { line, readExchangeRate } = await priceFor(60, {
      currencyConversion: { enabled: true, maxRateAgeDays: null },
      payloadExtra: { dealCurrency: 'dop' },
    });

    expect(readExchangeRate).toHaveBeenCalledTimes(1);
    // Tier 50 -> 2.5 USD, times 60 DOP per USD; the header price 3 would give 180.
    expect(line).toMatchObject({ Price: 150, Currency: 'DOP' });
    expect(line.currencyConversion).toMatchObject({ originalPrice: 2.5, convertedPrice: 150 });
    expect(line.quantityScale).toMatchObject({ applied: true, thresholdQuantity: 50 });
  });

  it('below the first tier the converted header price is used', async () => {
    const { line } = await priceFor(1, {
      currencyConversion: { enabled: true, maxRateAgeDays: null },
      payloadExtra: { dealCurrency: 'dop' },
    });

    expect(line).toMatchObject({ Price: 180, Currency: 'DOP' });
  });

  it('the quotation payload carries the deal currency and the tier price', async () => {
    const { line } = await priceFor(120, {
      currencyConversion: { enabled: true, maxRateAgeDays: null },
      payloadExtra: { dealCurrency: 'dop' },
    });
    const quotation = buildS4QuotationPayload({
      soldToParty: 'C1',
      lineItems: [{ hubspot_id: '1', hs_sku: line.itemCode, quantity: String(line.quantity), price: String(line.Price) }],
      productMappings: [
        { sourceField: 'ItemCode', targetField: 'hs_sku' },
        { sourceField: 'Quantity', targetField: 'quantity' },
      ],
      mappedDealFields: { TransactionCurrency: 'DOP' },
      salesDocumentConfig: {
        quotationType: 'AGN', salesOrganization: 'P100', distributionChannel: '01', division: '00', priceConditionType: 'ZPR0',
      },
      unitContext: { unitOptions: { priceUnit: true, quantityUnit: false }, unitsByMaterial: { MAT1: 'KG' } },
    });

    expect(quotation.TransactionCurrency).toBe('DOP');
    expect(quotation.to_Item[0].to_PricingElement[0]).toMatchObject({ ConditionRateValue: '120', ConditionCurrency: 'DOP' });
  });
});
