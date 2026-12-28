import { jest } from '@jest/globals';
import ProcessHubspotCreateQuotation from '../../../src/application/use-cases/ProcessHubspotCreateQuotation.js';

const S4_CONFIG = {
  quotationType: 'AGN',
  salesOrganization: 'ORG1',
  distributionChannel: 'CH',
  division: 'DIV',
  salesPersonPartnerFunction: null,
  priceConditionType: 'ZPR0',
};
const FLOOR_ON = {
  priceFloorNotice: {
    enabled: true,
    maxDiscountPercent: 10,
    maxDiscountPercentBySalesOrganization: {},
  },
};

const CREATED = { DocEntry: null, DocNum: null, DocumentNumber: 'TD10007321', DocumentLines: [] };

const event = {
  _id: 'event-1',
  eventType: 'createQuotation',
  payload: {
    portalId: '1',
    deal: { hs_object_id: 'deal-1' },
    company: { name: 'Acme', hs_object_id: 'c1' },
    line_items: [
      { hubspot_id: 'li-1', name: 'Product A', hs_sku: 'A01', quantity: '1', price: '85' },
      { hubspot_id: 'li-2', name: 'Product B', hs_sku: 'B01', quantity: '1', price: '200' },
    ],
  },
};
const tenantModels = { WebhookEvent: {}, SapDocumentLink: {} };

const item = (material, rate, extra = {}) => ({
  Material: material,
  to_PricingElement: [{
    ConditionType: 'ZPR0', ConditionRateValue: String(rate), ConditionCurrency: 'USD', ...extra,
  }],
});
const defaultPayload = () => ({
  TransactionCurrency: 'USD',
  to_Item: [item('A01', 85), item('B01', 200)],
});
const defaultListPrices = () => ({
  A01: { price: 100, currency: 'USD', conditionQuantity: 1 },
  B01: { price: 150, currency: 'USD', conditionQuantity: 1 },
});

function buildRuntimeRepository(sapFlavor) {
  return {
    resolveRuntimeContext: jest.fn().mockResolvedValue({
      mappings: { productMappings: [], dealMappings: [], dealOrdersQuotationsMappings: [] },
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
  config = FLOOR_ON,
  payload = defaultPayload(),
  listPrices = defaultListPrices(),
  listWarnings = [],
  listError = null,
  noteResult = { written: true, reason: null },
  withResolver = true,
  withNotifier = true,
  updateAfterSap = jest.fn().mockResolvedValue({}),
  existingLink = null,
} = {}) {
  const order = [];
  const resolver = {
    resolveListPrices: jest.fn(async () => {
      if (listError) throw listError;
      return { listPricesByMaterial: listPrices, warnings: listWarnings };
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
  const afterSap = jest.fn(async (...args) => {
    order.push('updateAfterSap');
    return updateAfterSap(...args);
  });
  const createQuotation = jest.fn().mockResolvedValue(CREATED);

  const useCase = new ProcessHubspotCreateQuotation({
    runtimeRepository: buildRuntimeRepository(sapFlavor),
    sapOrderAdapter: {},
    sapQuotationAdapter: {},
    hubspotWebhookAdapter: { updateAfterSap: afterSap },
    webhookReferenceRepository: { persistReferences: jest.fn() },
    sapDocumentLinkRepository: { findByDeal: jest.fn().mockResolvedValue(existingLink), create },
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
      salesDocumentBuilder: { buildQuotationPayload: () => payload },
      salesDocumentAdapter: { createQuotation },
      ...(withResolver ? { quotationUnitResolver: resolver } : {}),
    }),
    ...(withNotifier ? { notifyPriceFloorNotice: notify } : {}),
    buildWebhookSyncErrorEntry: jest.fn((entry) => entry),
    buildErrorResponseSnapshot: jest.fn((error) => ({ message: error.message })),
    buildWebhookSapAudit: jest.fn((auditTrail) => ({ auditTrail })),
    logger,
  });

  return { useCase, resolver, notify, logger, create, createQuotation, order, afterSap };
}

const run = (harness) => harness.useCase.execute({ event, tenantModels, tenantKey: 'tenant-a' });
const floorAudit = (result) => result.sapAudit.auditTrail.response_SAP.priceFloorNotice;

describe('ProcessHubspotCreateQuotation price floor notice (S/4)', () => {
  it('writes ONE note listing the offending lines, after the link and before the write-back', async () => {
    const harness = buildHarness();

    const result = await run(harness);

    expect(harness.notify).toHaveBeenCalledTimes(1);
    const args = harness.notify.mock.calls[0][0];
    expect(args).toMatchObject({ tenantModels, tenantKey: 'tenant-a', token: 'tok', dealId: 'deal-1' });
    expect(args.body).toBe(
      '<p><strong>Aviso de precio mínimo:</strong> hay un producto de esta cotización con un precio por debajo '
      + 'del mínimo permitido. La cotización sí se creó en SAP (número TD10007321).</p>'
      + '<p>El mínimo es el precio de lista menos el 10% de descuento máximo. Los precios son por unidad.</p>'
      + '<p>Producto: Product A | Precio: USD 85.00 | Mínimo: USD 90.00 | Diferencia: USD 5.00</p>'
      + '<p>Revisa estos precios antes de enviar la cotización al cliente.</p>'
    );
    expect(harness.order).toEqual(['link', 'note', 'updateAfterSap']);
    expect(floorAudit(result)).toMatchObject({
      outcome: 'notified',
      noteWritten: true,
      maxDiscountPercent: 10,
      belowMinimum: [{ material: 'A01', currency: 'USD', price: '85.00', minimum: '90.00', difference: '5.00' }],
    });
    expect(harness.resolver.resolveListPrices).toHaveBeenCalledWith({
      tenantModels,
      customer: '100053',
      salesOrganization: 'ORG1',
      distributionChannel: 'CH',
      dealCurrency: null,
      conditionType: 'ZPR0',
      materials: ['A01', 'B01'],
    });
  });

  it('puts several offending lines in the same single note', async () => {
    const harness = buildHarness({
      payload: { TransactionCurrency: 'USD', to_Item: [item('A01', 85), item('B01', 100)] },
    });

    await run(harness);

    expect(harness.notify).toHaveBeenCalledTimes(1);
    const { body } = harness.notify.mock.calls[0][0];
    expect(body).toContain('hay productos de esta cotización');
    expect(body).toContain('Producto: Product A | Precio: USD 85.00 | Mínimo: USD 90.00 | Diferencia: USD 5.00');
    expect(body).toContain('Producto: Product B | Precio: USD 100.00 | Mínimo: USD 135.00 | Diferencia: USD 35.00');
  });

  it('is unchanged when the option is off: no read, no note, no audit entry', async () => {
    const harness = buildHarness({ config: {} });

    const result = await run(harness);

    expect(harness.resolver.resolveListPrices).not.toHaveBeenCalled();
    expect(harness.notify).not.toHaveBeenCalled();
    expect(result.sapAudit.auditTrail.response_SAP).not.toHaveProperty('priceFloorNotice');
    expect(harness.order).toEqual(['link', 'updateAfterSap']);
  });

  it('does not apply to Business One', async () => {
    const harness = buildHarness({ sapFlavor: 'B1' });

    await run(harness);

    expect(harness.resolver.resolveListPrices).not.toHaveBeenCalled();
    expect(harness.notify).not.toHaveBeenCalled();
  });

  it('writes no note when every line is above the minimum, nor when one equals it exactly', async () => {
    const harness = buildHarness({
      payload: { TransactionCurrency: 'USD', to_Item: [item('A01', 90), item('B01', 200)] },
    });

    const result = await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
    expect(floorAudit(result)).toMatchObject({ outcome: 'within_floor', noteWritten: false });
  });

  it('uses the organization percentage over the general one', async () => {
    const harness = buildHarness({
      config: {
        priceFloorNotice: {
          enabled: true,
          maxDiscountPercent: 10,
          maxDiscountPercentBySalesOrganization: { ORG1: 20 },
        },
      },
      payload: { TransactionCurrency: 'USD', to_Item: [item('A01', 85), item('B01', 200)] },
    });

    const result = await run(harness);

    // 85 is below 90 (10%) but above 80 (20%): the organization percentage wins.
    expect(harness.notify).not.toHaveBeenCalled();
    expect(floorAudit(result)).toMatchObject({ outcome: 'within_floor', maxDiscountPercent: 20 });
  });

  it('falls back to the general percentage when the organization has no entry', async () => {
    const harness = buildHarness({
      config: {
        priceFloorNotice: {
          enabled: true,
          maxDiscountPercent: 10,
          maxDiscountPercentBySalesOrganization: { OTHER: 50 },
        },
      },
    });

    const result = await run(harness);

    expect(harness.notify).toHaveBeenCalledTimes(1);
    expect(floorAudit(result).maxDiscountPercent).toBe(10);
  });

  it('works with a percentage of 0', async () => {
    const harness = buildHarness({
      config: { priceFloorNotice: { enabled: true, maxDiscountPercent: 0, maxDiscountPercentBySalesOrganization: {} } },
      payload: { TransactionCurrency: 'USD', to_Item: [item('A01', 99), item('B01', 150)] },
    });

    await run(harness);

    const { body } = harness.notify.mock.calls[0][0];
    expect(body).toContain('Producto: Product A | Precio: USD 99.00 | Mínimo: USD 100.00 | Diferencia: USD 1.00');
    expect(body).not.toContain('Product B');
  });

  it('does nothing, reads nothing and logs when enabled without any percentage', async () => {
    const harness = buildHarness({
      config: { priceFloorNotice: { enabled: true, maxDiscountPercent: null, maxDiscountPercentBySalesOrganization: {} } },
    });

    const result = await run(harness);

    expect(harness.resolver.resolveListPrices).not.toHaveBeenCalled();
    expect(harness.notify).not.toHaveBeenCalled();
    expect(harness.logger.warn).toHaveBeenCalledWith(expect.objectContaining({
      msg: expect.stringContaining('no maximum discount percentage'),
      dealId: 'deal-1',
    }));
    expect(floorAudit(result).outcome).toBe('skipped_no_percent');
    expect(harness.order).toEqual(['link', 'updateAfterSap']);
  });

  it('writes no warning for a line without a SAP list price', async () => {
    const harness = buildHarness({ listPrices: { B01: { price: 150, currency: 'USD', conditionQuantity: 1 } } });

    await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
  });

  it('does not compare a line whose list price is in another currency (no conversion)', async () => {
    const harness = buildHarness({
      listPrices: {
        A01: { price: 100, currency: 'DOP', conditionQuantity: 1 },
        B01: { price: 150, currency: 'USD', conditionQuantity: 1 },
      },
    });

    const result = await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
    expect(floorAudit(result).outcome).toBe('within_floor');
  });

  it('compares unit prices: a rate sent per 1 KG against a list priced per 1000 KG', async () => {
    const harness = buildHarness({
      payload: {
        TransactionCurrency: 'USD',
        to_Item: [item('A01', 2, { ConditionQuantity: '1', ConditionQuantityUnit: 'KG' })],
      },
      listPrices: { A01: { price: 2.7, currency: 'USD', conditionQuantity: 1000 } },
    });

    await run(harness);

    expect(harness.notify.mock.calls[0][0].body)
      .toContain('Producto: Product A | Precio: USD 2.00 | Mínimo: USD 2.43 | Diferencia: USD 0.43');
  });

  it('only asks for the list price of lines that were sent with a price', async () => {
    const harness = buildHarness({
      payload: { TransactionCurrency: 'USD', to_Item: [item('A01', 85), { Material: 'B01' }] },
    });

    await run(harness);

    expect(harness.resolver.resolveListPrices.mock.calls[0][0].materials).toEqual(['A01']);
  });

  it('reads nothing when no line carries a price', async () => {
    const harness = buildHarness({ payload: { to_Item: [{ Material: 'A01' }] } });

    const result = await run(harness);

    expect(harness.resolver.resolveListPrices).not.toHaveBeenCalled();
    expect(floorAudit(result).outcome).toBe('nothing_to_compare');
  });

  it('keeps the quotation when the list price read throws, and records it', async () => {
    const harness = buildHarness({ listError: new Error('gateway timeout') });

    const result = await run(harness);

    expect(harness.notify).not.toHaveBeenCalled();
    expect(harness.afterSap).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ cardCode: '100053', dealId: 'deal-1' });
    expect(floorAudit(result)).toMatchObject({ outcome: 'failed', stage: 'list_prices', error: 'gateway timeout' });
    expect(harness.logger.error).toHaveBeenCalledWith(expect.objectContaining({ stage: 'list_prices' }));
  });

  it('records and logs the warnings of a partial list price read, and still compares the rest', async () => {
    const warnings = [{ code: 'list_price_lookup_failed', material: 'B01', message: 'boom' }];
    const harness = buildHarness({
      listPrices: { A01: { price: 100, currency: 'USD', conditionQuantity: 1 } },
      listWarnings: warnings,
    });

    const result = await run(harness);

    expect(harness.notify).toHaveBeenCalledTimes(1);
    expect(floorAudit(result).warnings).toEqual(warnings);
    expect(harness.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ warnings }));
  });

  it('keeps the quotation when the note write throws', async () => {
    const harness = buildHarness({ noteResult: new Error('hubspot down') });

    const result = await run(harness);

    expect(harness.afterSap).toHaveBeenCalledTimes(1);
    expect(result.cardCode).toBe('100053');
    expect(floorAudit(result)).toMatchObject({ outcome: 'failed', stage: 'note', noteWritten: false });
  });

  it('records a note that was not written without failing', async () => {
    const harness = buildHarness({ noteResult: { written: false, reason: 'notes_disabled' } });

    const result = await run(harness);

    expect(floorAudit(result)).toMatchObject({
      outcome: 'note_not_written', noteWritten: false, noteReason: 'notes_disabled',
    });
  });

  it.each([
    ['list price reader', { withResolver: false }],
    ['notifier', { withNotifier: false }],
  ])('skips and logs when the %s is not wired', async (_name, override) => {
    const harness = buildHarness(override);

    const result = await run(harness);

    expect(floorAudit(result).outcome).toBe('skipped_not_wired');
    expect(harness.logger.warn).toHaveBeenCalled();
    expect(harness.afterSap).toHaveBeenCalledTimes(1);
  });

  it('does not run again on a retry: an existing quotation link returns early', async () => {
    const harness = buildHarness({ existingLink: { cardCode: '100053', sapDocEntry: 1, sapDocNum: 2 } });

    await run(harness);

    expect(harness.createQuotation).not.toHaveBeenCalled();
    expect(harness.resolver.resolveListPrices).not.toHaveBeenCalled();
    expect(harness.notify).not.toHaveBeenCalled();
  });
});
