import { jest } from '@jest/globals';
import SyncS4LineItemPricesByPriceList from '../../../src/application/use-cases/SyncS4LineItemPricesByPriceList.js';
import { createSapCallRecorder } from '../../../src/infrastructure/sap/sapCallRecorder.js';
import { buildS4QuotationPayload } from '../../../src/domain/orders/s4-sales-document-builder.service.js';

const AREA_ROW = {
  Customer: 'C1', SalesOrganization: 'P100', DistributionChannel: '01', Division: 'SC', PriceListType: 'ZC',
};
const RATE_ROWS = {
  DOP: { AbsoluteExchangeRate: '60.25000', ExchangeRateEffectiveDate: '2026-12-24T00:00:00' },
  GTQ: { AbsoluteExchangeRate: '7.70000', ExchangeRateEffectiveDate: '2026-12-22T00:00:00' },
};
const CONVERSION_ON = { enabled: true, maxRateAgeDays: null };

function candidate(overrides = {}) {
  return {
    conditionRecord: '1',
    conditionTable: '502',
    priceListType: 'ZC',
    conditionRateValue: 10,
    conditionCurrency: 'USD',
    conditionQuantity: 1,
    conditionQuantityUnit: 'EA',
    conditionIsDeleted: false,
    ...overrides,
  };
}

function build({
  currencyConversion = CONVERSION_ON,
  sellerNotes = false,
  candidates = [candidate()],
  candidateFor = null,
  rateRows = RATE_ROWS,
  rateError = null,
  withReader = true,
  history = null,
  record = null,
  updateError = null,
} = {}) {
  const readExchangeRate = jest.fn(async ({ sourceCurrency }) => {
    if (rateError) {
      throw rateError;
    }

    return rateRows[sourceCurrency] ?? null;
  });
  const hubspotPriceClient = {
    getAccessToken: async () => 'token',
    readLineItems: jest.fn(async () => ({
      lineItems: [{ id: '1', itemCode: 'MAT1', properties: record }],
      failures: [],
    })),
    updateLineItems: jest.fn(async () => {
      if (updateError) {
        throw updateError;
      }

      return { payload: {}, response: { results: [{ id: '1' }] } };
    }),
    updateDealAmount: jest.fn(async () => ({ payload: {}, response: {} })),
  };
  const notifier = jest.fn(async () => true);
  const logger = { warn: jest.fn(), info: jest.fn() };
  const useCase = new SyncS4LineItemPricesByPriceList({
    credentialRepository: {
      resolveS4PriceListConfig: jest.fn(async () => ({
        conditionType: 'ZPR0',
        currencyProperty: 'cur',
        defaultPriceListType: 'ZA',
        defaultPriceListBySalesArea: {},
        ...(sellerNotes ? { sellerNotes: true } : {}),
        ...(currencyConversion ? { currencyConversion } : {}),
        ...(record ? { sapPriceProperty: 'sap_price' } : {}),
      })),
      resolveHubspotCredentials: jest.fn(async () => ({})),
      resolveSapCredentials: jest.fn(async () => ({ serviceLayerBaseUrl: 'https://sap' })),
    },
    createPriceListClient: () => ({
      fetchCustomerSalesAreas: async () => [AREA_ROW],
      fetchConditionCandidates: async ({ material }) => (candidateFor ? candidateFor(material) : candidates),
    }),
    ...(withReader ? { createExchangeRateReader: () => ({ readExchangeRate }) } : {}),
    hubspotPriceClient,
    buildErrorResponseSnapshot: (error) => ({ message: error.message }),
    buildWebhookSyncErrorEntry: (entry) => entry,
    buildLineItemPriceAudit: (trail) => trail,
    createSapCallRecorder,
    notifyLineItemPriceOutcome: notifier,
    dateProvider: () => new Date('2026-12-26T10:00:00.000Z'),
    listWritableLineItemPropertyNames: async () => new Set(['sap_price']),
    logger,
    ...(history ? { stockNoticeHistory: history } : {}),
  });

  return {
    useCase, readExchangeRate, hubspotPriceClient, notifier, logger,
  };
}

function memoryHistory() {
  const priceNotes = [];

  return {
    readLastPriceNote: jest.fn(async () => priceNotes.at(-1) ?? null),
    readLast: jest.fn(async () => null),
    remember(audit) {
      if (audit?.rounds?.[0]?.priceNote) {
        priceNotes.push(audit.rounds[0].priceNote);
      }
    },
  };
}

const CONTEXT = { tenantModels: {}, tenant: {}, tenantKey: 'tenant-a' };
const payload = (extra = {}, lineItems = [{ id: '1', itemCode: 'MAT1', quantity: 1 }]) => ({
  dealId: '77', customer: 'C1', salesOrganization: 'p100', distributionChannel: '01', dealCurrency: 'dop', lineItems, ...extra,
});
const written = (client) => client.updateLineItems.mock.calls[0][0].enrichedLineItems;

describe('currencyConversion OFF (default): behaves as before', () => {
  it.each([null, { enabled: false }])('skips the line, writes no price and never reads a rate (%j)', async (currencyConversion) => {
    const { useCase, readExchangeRate, hubspotPriceClient } = build({ currencyConversion });

    await expect(useCase.execute(payload(), CONTEXT)).rejects.toMatchObject({ noteReason: 'noPricesResolved' });

    expect(readExchangeRate).not.toHaveBeenCalled();
    expect(hubspotPriceClient.updateLineItems).not.toHaveBeenCalled();
  });

  it('keeps today\'s original price note (English reason, written every time) for a skipped currency', async () => {
    const { useCase, notifier } = build({
      currencyConversion: null,
      candidateFor: (material) => [material === 'MAT1' ? candidate() : candidate({ conditionCurrency: 'DOP' })],
    });
    const lines = [{ id: '1', itemCode: 'MAT1', quantity: 1 }, { id: '2', itemCode: 'MAT2', quantity: 1 }];

    const first = await useCase.execute(payload({}, lines), CONTEXT);
    await useCase.execute(payload({}, lines), CONTEXT);

    expect(first.audit.rounds[0]).not.toHaveProperty('priceNote');
    expect(notifier).toHaveBeenCalledTimes(2);
    expect(notifier.mock.calls[0][0].body).toContain('condition currency USD does not match the deal currency DOP');
  });
});

describe('currencyConversion ON: the price is converted with the SAP rate', () => {
  it('USD list, DOP deal: multiplies by the rate and writes the deal currency', async () => {
    const { useCase, hubspotPriceClient, readExchangeRate } = build();
    const result = await useCase.execute(payload(), CONTEXT);
    const [line] = written(hubspotPriceClient);

    expect(readExchangeRate).toHaveBeenCalledTimes(1);
    expect(readExchangeRate).toHaveBeenCalledWith({ sourceCurrency: 'DOP', targetCurrency: 'USD' });
    expect(line).toMatchObject({
      Price: 602.5, Currency: 'DOP', lineTotal: 602.5,
      additionalProperties: { cur: 'DOP' },
      currencyConversion: {
        fromCurrency: 'USD', toCurrency: 'DOP', originalPrice: 10, convertedPrice: 602.5, multiplier: 60.25, rateDate: '2026-12-24',
      },
    });
    expect(hubspotPriceClient.updateDealAmount.mock.calls[0][0].totalAmount).toBe(602.5);
    expect(result.data.currencies).toEqual(['DOP']);
    expect(result.data.skippedLineItems).toEqual([]);
  });

  it('DOP list, USD deal: divides by the rate (103,546.01 DOP = 1,718.61 USD)', async () => {
    const { useCase, hubspotPriceClient } = build({
      candidates: [candidate({ conditionRateValue: 103546.01, conditionCurrency: 'DOP' })],
    });

    await useCase.execute(payload({ dealCurrency: 'USD' }), CONTEXT);

    expect(written(hubspotPriceClient)[0]).toMatchObject({ Price: 1718.61, Currency: 'USD' });
  });

  it('DOP list, GTQ deal: goes through USD with two rates and shows the older date', async () => {
    const { useCase, hubspotPriceClient, readExchangeRate, notifier } = build({
      candidates: [candidate({ conditionRateValue: 602.5, conditionCurrency: 'DOP' })],
    });

    await useCase.execute(payload({ dealCurrency: 'GTQ' }), CONTEXT);

    expect(readExchangeRate).toHaveBeenCalledTimes(2);
    expect(written(hubspotPriceClient)[0]).toMatchObject({ Price: 77, Currency: 'GTQ' });
    expect(notifier.mock.calls[0][0].body).toContain('1 DOP = 0.12780083 GTQ, vigente al 2026-12-22.');
  });

  it('reads each rate once per event however many lines are converted', async () => {
    const { useCase, readExchangeRate, hubspotPriceClient } = build();
    const lines = [{ id: '1', itemCode: 'MAT1', quantity: 1 }, { id: '2', itemCode: 'MAT2', quantity: 2 }];

    await useCase.execute(payload({}, lines), CONTEXT);

    expect(readExchangeRate).toHaveBeenCalledTimes(1);
    expect(written(hubspotPriceClient).map((line) => line.Price)).toEqual([602.5, 602.5]);
  });

  it('keeps the quantity and the "per unit" meaning: the price is per ONE unit, whatever the pricing unit', async () => {
    // 2,000 USD for 1,000 KG is 2 USD per KG, 120.50 DOP per KG; 5 KG are 602.50 DOP.
    const { useCase, hubspotPriceClient } = build({
      candidates: [candidate({ conditionRateValue: 2000, conditionQuantity: 1000, conditionQuantityUnit: 'KG' })],
    });

    await useCase.execute(payload({}, [{ id: '1', itemCode: 'MAT1', quantity: 5 }]), CONTEXT);

    expect(written(hubspotPriceClient)[0]).toMatchObject({
      quantity: 5,
      Price: 120.5,
      lineTotal: 602.5,
      conditionQuantityUnit: 'KG',
      currencyConversion: { originalPrice: 2, convertedPrice: 120.5 },
    });
  });

  it('records the rate read in the SAP call audit', async () => {
    const { useCase } = build();
    const result = await useCase.execute(payload(), CONTEXT);

    expect(result.audit.calls.some((call) => call.path === '/FAC_CURRENCY_EXCHANGE_RATE_SRV/C_CrcyExchangeRateTrend'
      && call.ok === true)).toBe(true);
  });

  it('a price already in the deal currency is not converted and reads no rate', async () => {
    const { useCase, readExchangeRate, hubspotPriceClient } = build({
      candidates: [candidate({ conditionCurrency: 'DOP', conditionRateValue: 99 })],
    });

    await useCase.execute(payload(), CONTEXT);

    expect(readExchangeRate).not.toHaveBeenCalled();
    expect(written(hubspotPriceClient)[0]).toMatchObject({ Price: 99, Currency: 'DOP' });
    expect(written(hubspotPriceClient)[0]).not.toHaveProperty('currencyConversion');
  });
});

describe('currencyConversion ON: no usable rate behaves as today', () => {
  const noRate = async (options) => {
    const harness = build(options);
    const error = await harness.useCase.execute(payload(), CONTEXT).then(() => null, (thrown) => thrown);

    return { ...harness, error };
  };

  it('SAP has no rate: no price for the line', async () => {
    const { error, hubspotPriceClient } = await noRate({ rateRows: {} });

    expect(error).toMatchObject({ noteReason: 'noPricesResolved' });
    expect(hubspotPriceClient.updateLineItems).not.toHaveBeenCalled();
  });

  it.each([
    ['zero', '0'], ['negative', '-60.25'], ['NaN', 'NaN'], ['text', 'abc'], ['empty', ''],
  ])('invalid rate (%s): no price for the line', async (_label, value) => {
    const { error } = await noRate({
      rateRows: { DOP: { AbsoluteExchangeRate: value, ExchangeRateEffectiveDate: '2026-12-24T00:00:00' } },
    });

    expect(error).toMatchObject({ noteReason: 'noPricesResolved' });
  });

  it('SAP FX read throws: degrades to the old behaviour and never breaks the flow', async () => {
    const { error, logger } = await noRate({ rateError: new Error('boom') });

    expect(error).toMatchObject({ noteReason: 'noPricesResolved' });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'boom', currency: 'DOP' }));
  });

  it('a failed rate read does not stop the lines that do not need it', async () => {
    const { useCase, hubspotPriceClient, result } = build({
      rateError: new Error('boom'),
      candidateFor: (material) => [material === 'MAT1' ? candidate() : candidate({ conditionCurrency: 'DOP', conditionRateValue: 5 })],
    });
    const lines = [{ id: '1', itemCode: 'MAT1', quantity: 1 }, { id: '2', itemCode: 'MAT2', quantity: 1 }];

    const outcome = await useCase.execute(payload({}, lines), CONTEXT);

    expect(result).toBeUndefined();
    expect(written(hubspotPriceClient).map((line) => [line.id, line.Price])).toEqual([['2', 5]]);
    expect(outcome.data.skippedLineItems.map((item) => item.id)).toEqual(['1']);
  });

  it('no exchange rate reader wired: same as no rate', async () => {
    const { error } = await noRate({ withReader: false });

    expect(error).toMatchObject({ noteReason: 'noPricesResolved' });
  });

  it('a line without rate gets the existing currency reason while the others are converted', async () => {
    const { useCase, notifier, hubspotPriceClient } = build({
      rateRows: { DOP: RATE_ROWS.DOP },
      // MAT2 is listed in GTQ and there is no GTQ rate.
      candidateFor: (material) => [
        material === 'MAT1' ? candidate() : candidate({ conditionCurrency: 'GTQ', conditionRateValue: 7 }),
      ],
    });

    const result = await useCase.execute(payload({}, [
      { id: '1', itemCode: 'MAT1', quantity: 1 }, { id: '2', itemCode: 'MAT2', quantity: 1 },
    ]), CONTEXT);

    expect(written(hubspotPriceClient).map((line) => line.id)).toEqual(['1']);
    expect(result.data.skippedLineItems).toHaveLength(1);
    expect(notifier).toHaveBeenCalledTimes(1);
    expect(notifier.mock.calls[0][0].body)
      .toContain('<strong>MAT2</strong>: El precio de SAP está en GTQ y el negocio está en DOP');
    expect(notifier.mock.calls[0][0].body).toContain('<strong>MAT1</strong>: precio unitario original USD 10.00');
  });
});

describe('currencyConversion ON: maxRateAgeDays', () => {
  it('rate older than the limit: treated as no rate', async () => {
    // The DOP rate is 2 days old.
    const { useCase, hubspotPriceClient } = build({ currencyConversion: { enabled: true, maxRateAgeDays: 1 } });

    await expect(useCase.execute(payload(), CONTEXT)).rejects.toMatchObject({ noteReason: 'noPricesResolved' });
    expect(hubspotPriceClient.updateLineItems).not.toHaveBeenCalled();
  });

  it('rate inside the limit converts', async () => {
    const { useCase, hubspotPriceClient } = build({ currencyConversion: { enabled: true, maxRateAgeDays: 2 } });

    await useCase.execute(payload(), CONTEXT);

    expect(written(hubspotPriceClient)[0].Price).toBe(602.5);
  });

  it('no limit: an old rate still converts', async () => {
    const { useCase, hubspotPriceClient } = build({
      rateRows: { DOP: { AbsoluteExchangeRate: '60.25', ExchangeRateEffectiveDate: '2019-01-01T00:00:00' } },
    });

    await useCase.execute(payload(), CONTEXT);

    expect(written(hubspotPriceClient)[0].Price).toBe(602.5);
  });
});

describe('currencyConversion ON: the seller price is never touched', () => {
  it('a typed price is kept, nothing is claimed as converted, and the next SAP price is stored converted', async () => {
    const { useCase, hubspotPriceClient, notifier } = build({ record: { price: '700', sap_price: '602.5' } });

    await useCase.execute(payload(), CONTEXT);

    expect(written(hubspotPriceClient)[0]).toMatchObject({
      Price: 700, keepPrice: true, sapPrice: 602.5, Currency: 'DOP',
    });
    expect(written(hubspotPriceClient)[0].additionalProperties.sap_price).toBe('602.5');
    expect(notifier).not.toHaveBeenCalled();
  });

  it('a line whose price is the last SAP price is converted again (not manual)', async () => {
    const { useCase, hubspotPriceClient } = build({ record: { price: '602.5', sap_price: '602.5' } });

    await useCase.execute(payload(), CONTEXT);

    expect(written(hubspotPriceClient)[0]).toMatchObject({ Price: 602.5 });
    expect(written(hubspotPriceClient)[0]).not.toHaveProperty('keepPrice');
  });
});

describe('currencyConversion ON: one deal note, never repeated', () => {
  const NOTE = '<p><strong>Precios de SAP: convertidos a la moneda del negocio</strong></p>'
    + '<p>Cliente SAP: C1 &middot; Área de ventas: P100/01/SC &middot; Lista de precios: ZC</p>'
    + '<p>El precio de SAP de este producto está en USD y el negocio está en DOP, así que se convirtió'
    + ' con la tasa de cambio de SAP: 1 USD = 60.25 DOP, vigente al 2026-12-24.</p>'
    + '<ul><li><strong>MAT1</strong>: precio unitario original USD 10.00, convertido DOP 602.50</li></ul>';

  it('writes the note with the original price, the rate and its date, in neutral Spanish', async () => {
    const { useCase, notifier } = build();

    await useCase.execute(payload(), CONTEXT);

    expect(notifier).toHaveBeenCalledTimes(1);
    expect(notifier.mock.calls[0][0].body).toBe(NOTE);
    expect(notifier.mock.calls[0][0].body).not.toMatch(/\bvos\b|tenés|ZPR0|condition record|rate type/i);
  });

  it('is not written again when the next event of the deal says the same, and it is recorded', async () => {
    const history = memoryHistory();
    const { useCase, notifier } = build({ history });
    const first = await useCase.execute(payload(), CONTEXT);

    expect(first.audit.rounds[0].priceNote).toMatchObject({ kind: 'converted', noteWritten: true });
    history.remember(first.audit);

    const second = await useCase.execute(payload(), CONTEXT);

    expect(notifier).toHaveBeenCalledTimes(1);
    expect(second.audit.rounds[0].priceNote).toMatchObject({ noteWritten: true, skipped: 'unchanged' });
  });

  it('is written again when the facts change (a new rate)', async () => {
    const history = memoryHistory();
    const { useCase, notifier } = build({ history });
    history.remember(await useCase.execute(payload(), CONTEXT));

    const changed = build({
      history,
      rateRows: { DOP: { AbsoluteExchangeRate: '61', ExchangeRateEffectiveDate: '2026-12-25T00:00:00' } },
    });
    await changed.useCase.execute(payload(), CONTEXT);

    expect(notifier).toHaveBeenCalledTimes(1);
    expect(changed.notifier).toHaveBeenCalledTimes(1);
    expect(changed.notifier.mock.calls[0][0].body).toContain('1 USD = 61 DOP, vigente al 2026-12-25.');
  });

  it('pluralizes and lists every converted line with its own prices', async () => {
    const { useCase, notifier } = build();
    const lines = [{ id: '1', itemCode: 'MAT1', quantity: 1 }, { id: '2', itemCode: 'MAT2', quantity: 1 }];

    await useCase.execute(payload({}, lines), CONTEXT);

    const [{ body }] = notifier.mock.calls[0];
    expect(body).toContain('Los precios de SAP de estos productos están en USD y el negocio está en DOP,'
      + ' así que se convirtieron con la tasa de cambio de SAP: 1 USD = 60.25 DOP, vigente al 2026-12-24.');
    expect(body).toContain('<strong>MAT1</strong>: precio unitario original USD 10.00, convertido DOP 602.50');
    expect(body).toContain('<strong>MAT2</strong>: precio unitario original USD 10.00, convertido DOP 602.50');
  });
});

describe('the quotation sent to SAP carries the deal currency and the converted price', () => {
  const productMappings = [
    { sourceField: 'ItemCode', targetField: 'hs_sku' },
    { sourceField: 'Quantity', targetField: 'quantity' },
  ];

  it('uses the deal currency and the converted unit price, also with the pricing unit option', async () => {
    const { useCase, hubspotPriceClient } = build();
    await useCase.execute(payload({}, [{ id: '1', itemCode: 'MAT1', quantity: 3 }]), CONTEXT);
    const [line] = written(hubspotPriceClient);

    // What HubSpot now holds on the line is the converted price; the quotation builder reads it.
    const quotation = buildS4QuotationPayload({
      soldToParty: 'C1',
      lineItems: [{ hubspot_id: '1', hs_sku: line.itemCode, quantity: String(line.quantity), price: String(line.Price) }],
      productMappings,
      mappedDealFields: { TransactionCurrency: 'DOP' },
      salesDocumentConfig: {
        quotationType: 'AGN', salesOrganization: 'P100', distributionChannel: '01', division: '00', priceConditionType: 'ZPR0',
      },
      unitContext: { unitOptions: { priceUnit: true, quantityUnit: false }, unitsByMaterial: { MAT1: 'EA' } },
    });

    expect(quotation.TransactionCurrency).toBe('DOP');
    expect(quotation.to_Item[0].RequestedQuantity).toBe('3');
    expect(quotation.to_Item[0].to_PricingElement).toEqual([{
      ConditionType: 'ZPR0',
      ConditionRateValue: '602.5',
      ConditionCurrency: 'DOP',
      ConditionQuantity: '1',
      ConditionQuantityUnit: 'EA',
    }]);
  });
});

describe('currencyConversion ON: failures keep the existing path', () => {
  it('a HubSpot write failure does not claim a conversion', async () => {
    const { useCase, notifier } = build({ updateError: new Error('hubspot down') });

    await expect(useCase.execute(payload(), CONTEXT)).rejects.toThrow('hubspot down');

    expect(notifier.mock.calls.every(([call]) => !call.body.includes('convertid'))).toBe(true);
  });
});
