import { jest } from '@jest/globals';
import ProcessHubspotCreateQuotation from '../../../src/application/use-cases/ProcessHubspotCreateQuotation.js';
import ProcessHubspotUpdateQuotation from '../../../src/application/use-cases/ProcessHubspotUpdateQuotation.js';
import { buildS4QuotationPayload } from '../../../src/domain/orders/s4-sales-document-builder.service.js';

const noopSyncError = {
  buildWebhookSyncErrorEntry: jest.fn((x) => x),
  buildErrorResponseSnapshot: jest.fn((e) => ({ message: e.message })),
  buildWebhookSapAudit: jest.fn((auditTrail) => ({ auditTrail })),
};

const mappings = {
  companyMappings: [],
  contactBusinessPartnerMappings: [],
  contactEmployeeMappings: [],
  addressMappings: [],
  productMappings: [
    { sourceField: 'ItemCode', targetField: 'hs_sku' },
    { sourceField: 'Quantity', targetField: 'quantity' },
  ],
  dealMappings: [],
  dealOrdersQuotationsMappings: [{ sourceField: 'TransactionCurrency', targetField: 'deal_currency_code' }],
};

function buildContext() {
  return {
    mappings,
    sapFlavor: 'S4',
    sapConfig: { serviceLayerBaseUrl: 'https://sap.test' },
    hubspotCredentials: { _id: 'cred-1', clientConfigId: 'cfg-1' },
    taxCodes: [],
    miscPriceCalculationConfig: null,
  };
}

function buildRuntimeRepository() {
  return {
    resolveRuntimeContext: jest.fn().mockResolvedValue(buildContext()),
    resolveGroupCodeDefaults: jest.fn().mockResolvedValue(null),
    findOwnerMappingByHubspotOwner: jest.fn().mockResolvedValue(null),
    resolveAddressExtensionMappings: jest.fn().mockResolvedValue([]),
    resolveAddressStreetMaxLength: jest.fn().mockResolvedValue(100),
  };
}

const tenantModels = { WebhookEvent: {}, SapDocumentLink: {} };
const baseConfig = {
  quotationType: 'AGN',
  salesOrganization: 'ORG',
  distributionChannel: '01',
  division: '00',
  salesPersonPartnerFunction: null,
  priceConditionType: 'ZPR0',
};

describe('create quotation with the unit options', () => {
  const createEvent = {
    _id: 'event-1',
    eventType: 'createQuotation',
    payload: {
      portalId: '1',
      deal: { hs_object_id: 'd1', deal_currency_code: 'USD' },
      company: { name: 'Acme', hs_object_id: 'c1' },
      line_items: [
        { hubspot_id: 'li-1', hs_sku: 'M1', quantity: '1', price: '1.02' },
        { hubspot_id: 'li-2', hs_sku: 'M2', quantity: '2', price: '5' },
      ],
    },
  };

  function build({ config = {}, resolveUnits, withResolver = true } = {}) {
    const createQuotation = jest.fn().mockResolvedValue({ DocEntry: 1, DocNum: 1, DocumentNumber: '1' });
    const quotationUnitResolver = { resolveUnits };
    const logger = { warn: jest.fn(), info: jest.fn() };
    const useCase = new ProcessHubspotCreateQuotation({
      runtimeRepository: buildRuntimeRepository(),
      sapOrderAdapter: {},
      sapQuotationAdapter: {},
      hubspotWebhookAdapter: { updateAfterSap: jest.fn().mockResolvedValue({}) },
      webhookReferenceRepository: { persistReferences: jest.fn() },
      sapDocumentLinkRepository: { findByDeal: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({}) },
      salesDocumentConfigRepository: { getSalesDocumentConfig: async () => ({ ...baseConfig, ...config }) },
      salesDocumentStrategyFactory: () => ({
        documentBusinessPartnerResolver: {
          findOrCreateForDocument: jest.fn().mockResolvedValue({
            cardCode: '100053',
            businessPartnerResult: { created: false },
            contactEmployeeResult: { created: false, internalCodes: [] },
            contactEmployeeFailures: [],
            hubspotToken: 't',
            dealContactIsContactEmployee: false,
          }),
        },
        salesDocumentBuilder: { buildQuotationPayload: buildS4QuotationPayload },
        salesDocumentAdapter: { createQuotation },
        ...(withResolver ? { quotationUnitResolver } : {}),
      }),
      ...noopSyncError,
      logger,
    });
    return { useCase, createQuotation, quotationUnitResolver, logger };
  }

  const sentItems = (createQuotation) => createQuotation.mock.calls[0][0].quotationPayload.to_Item;

  it('options off: nothing is looked up and the payload is the one built without units', async () => {
    const resolveUnits = jest.fn();
    const { useCase, createQuotation } = build({ resolveUnits });

    await useCase.execute({ event: createEvent, tenantModels });

    expect(resolveUnits).not.toHaveBeenCalled();
    const expected = buildS4QuotationPayload({
      soldToParty: '100053',
      lineItems: createEvent.payload.line_items,
      productMappings: mappings.productMappings,
      mappedDealFields: { TransactionCurrency: 'USD' },
      salesDocumentConfig: baseConfig,
    });
    expect(JSON.stringify(createQuotation.mock.calls[0][0].quotationPayload)).toBe(JSON.stringify(expected));
  });

  it('both on: asks once for every material with the deal sales area and sends the units', async () => {
    const resolveUnits = jest.fn().mockResolvedValue({ unitsByMaterial: { M1: 'KG', M2: 'GLN' }, warnings: [] });
    const { useCase, createQuotation } = build({
      config: { priceUnit: { enabled: true }, quantityUnit: { enabled: true } },
      resolveUnits,
    });

    await useCase.execute({ event: createEvent, tenantModels });

    expect(resolveUnits).toHaveBeenCalledTimes(1);
    expect(resolveUnits).toHaveBeenCalledWith(expect.objectContaining({
      tenantModels,
      customer: '100053',
      salesOrganization: 'ORG',
      distributionChannel: '01',
      dealCurrency: 'USD',
      conditionType: 'ZPR0',
      materials: ['M1', 'M2'],
    }));
    const [first, second] = sentItems(createQuotation);
    expect(first).toMatchObject({
      RequestedQuantityUnit: 'KG',
      to_PricingElement: [{ ConditionRateValue: '1.02', ConditionQuantity: '1', ConditionQuantityUnit: 'KG' }],
    });
    expect(second).toMatchObject({ RequestedQuantityUnit: 'GLN' });
  });

  it('priceUnit alone sends only the pricing unit; quantityUnit alone only the item unit', async () => {
    const resolveUnits = jest.fn().mockResolvedValue({ unitsByMaterial: { M1: 'KG', M2: 'UN' }, warnings: [] });
    const priceOnly = build({ config: { priceUnit: { enabled: true } }, resolveUnits });
    await priceOnly.useCase.execute({ event: createEvent, tenantModels });
    expect(sentItems(priceOnly.createQuotation)[0]).not.toHaveProperty('RequestedQuantityUnit');
    expect(sentItems(priceOnly.createQuotation)[0].to_PricingElement[0].ConditionQuantityUnit).toBe('KG');

    const quantityOnly = build({ config: { quantityUnit: { enabled: true } }, resolveUnits });
    await quantityOnly.useCase.execute({ event: createEvent, tenantModels });
    expect(sentItems(quantityOnly.createQuotation)[0].RequestedQuantityUnit).toBe('KG');
    expect(sentItems(quantityOnly.createQuotation)[0].to_PricingElement[0]).not.toHaveProperty('ConditionQuantityUnit');
  });

  it('no unit found: the payload is sent as today and the warning reaches the log and the audit', async () => {
    const warning = { code: 'unit_not_found', material: 'M1', message: 'No applicable price condition record found for material M1' };
    const resolveUnits = jest.fn().mockResolvedValue({ unitsByMaterial: { M2: 'UN' }, warnings: [warning] });
    const { useCase, createQuotation, logger } = build({
      config: { priceUnit: { enabled: true }, quantityUnit: { enabled: true } },
      resolveUnits,
    });

    const result = await useCase.execute({ event: createEvent, tenantModels });

    const [first, second] = sentItems(createQuotation);
    expect(first).not.toHaveProperty('RequestedQuantityUnit');
    expect(first.to_PricingElement[0]).not.toHaveProperty('ConditionQuantityUnit');
    expect(second.RequestedQuantityUnit).toBe('UN');
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ code: 'unit_not_found', material: 'M1' }));
    expect(result.sapAudit.auditTrail.response_SAP.warnings).toEqual([warning]);
  });

  it('a lookup that throws never fails the quotation', async () => {
    const resolveUnits = jest.fn().mockRejectedValue(new Error('boom'));
    const { useCase, createQuotation, logger } = build({ config: { priceUnit: { enabled: true } }, resolveUnits });

    const result = await useCase.execute({ event: createEvent, tenantModels });

    expect(createQuotation).toHaveBeenCalledTimes(1);
    expect(sentItems(createQuotation)[0].to_PricingElement[0]).not.toHaveProperty('ConditionQuantityUnit');
    expect(logger.warn).toHaveBeenCalled();
    expect(result.sapAudit.auditTrail.response_SAP.warnings[0]).toMatchObject({ code: 'unit_lookup_failed' });
  });

  it('a strategy without a unit resolver warns instead of failing', async () => {
    const { useCase, createQuotation } = build({ config: { quantityUnit: { enabled: true } }, withResolver: false });

    const result = await useCase.execute({ event: createEvent, tenantModels });

    expect(createQuotation).toHaveBeenCalledTimes(1);
    expect(result.sapAudit.auditTrail.response_SAP.warnings[0]).toMatchObject({ code: 'unit_lookup_failed' });
  });
});

describe('update quotation with the unit options', () => {
  const pricing = (overrides = {}) => ({
    conditionType: 'ZPR0', rate: 1.02, currency: 'USD', step: '11', counter: '1',
    quantity: 1, quantityUnit: 'KG', isManual: true, ...overrides,
  });
  const sapItem = (overrides = {}) => ({
    lineNum: 10, material: 'M1', plant: null, quantity: 1, quantityUnit: 'KG', status: 'A', rejectionReason: null,
    pricing: [pricing()], ...overrides,
  });
  const header = {
    overallStatus: 'A', currency: 'USD', soldToParty: '100053', salesOrganization: 'ORG', distributionChannel: '01',
  };
  const updateEvent = (lineItems) => ({
    _id: 'event-u',
    eventType: 'updateQuotation',
    payload: { portalId: '1', deal: { hs_object_id: 'd1' }, line_items: lineItems },
  });
  const sameLine = [{ hubspot_id: 'li-1', hs_sku: 'M1', quantity: '1', price: '1.02' }];

  function build({ config = {}, items = [sapItem()], resolveUnits, hdr = header } = {}) {
    const salesDocumentAdapter = {
      getQuotation: jest.fn().mockResolvedValue({ header: hdr, items }),
      patchQuotationItem: jest.fn().mockResolvedValue({}),
      patchQuotationItemPricing: jest.fn().mockResolvedValue({}),
      createQuotationItem: jest.fn().mockResolvedValue({}),
      deleteQuotationItem: jest.fn().mockResolvedValue({}),
    };
    const logger = { warn: jest.fn(), info: jest.fn() };
    const useCase = new ProcessHubspotUpdateQuotation({
      runtimeRepository: buildRuntimeRepository(),
      sapQuotationAdapter: {},
      sapDocumentLinkRepository: {
        findByDeal: jest.fn().mockResolvedValue({
          _id: 'link-1',
          cardCode: '100053',
          sapDocEntry: 1,
          sapDocNum: 1,
          lines: [{ hubspotLineItemId: 'li-1', sapLineNum: 10, sku: 'M1' }],
        }),
        updateLines: jest.fn(),
      },
      salesDocumentStrategyFactory: jest.fn().mockReturnValue({
        salesDocumentAdapter,
        quotationUnitResolver: { resolveUnits },
      }),
      salesDocumentConfigRepository: { getSalesDocumentConfig: async () => ({ ...baseConfig, ...config }) },
      warehouseStockConfigRepository: { getWarehouseStockConfig: async () => ({ rawFields: null }) },
      ...noopSyncError,
      logger,
    });
    return { useCase, salesDocumentAdapter, logger };
  }

  it('options off: no lookup, and an item priced per 1000 KG with the same amount is left alone (as today)', async () => {
    const resolveUnits = jest.fn();
    const { useCase, salesDocumentAdapter } = build({
      items: [sapItem({ pricing: [pricing({ quantity: 1000 })] })],
      resolveUnits,
    });

    await useCase.execute({ event: updateEvent(sameLine), tenantModels });

    expect(resolveUnits).not.toHaveBeenCalled();
    expect(salesDocumentAdapter.patchQuotationItemPricing).not.toHaveBeenCalled();
    expect(salesDocumentAdapter.patchQuotationItem).not.toHaveBeenCalled();
  });

  it('priceUnit on: same amount but priced per 1000 KG sends the pricing patch with the unit', async () => {
    const resolveUnits = jest.fn().mockResolvedValue({ unitsByMaterial: { M1: 'KG' }, warnings: [] });
    const { useCase, salesDocumentAdapter } = build({
      config: { priceUnit: { enabled: true } },
      items: [sapItem({ pricing: [pricing({ quantity: 1000 })] })],
      resolveUnits,
    });

    await useCase.execute({ event: updateEvent(sameLine), tenantModels });

    expect(resolveUnits).toHaveBeenCalledWith(expect.objectContaining({
      customer: '100053', salesOrganization: 'ORG', distributionChannel: '01', dealCurrency: 'USD', materials: ['M1'],
    }));
    expect(salesDocumentAdapter.patchQuotationItemPricing).toHaveBeenCalledWith({
      quotationId: '1',
      lineNum: 10,
      step: '11',
      counter: '1',
      rate: 1.02,
      conditionQuantity: 1,
      conditionQuantityUnit: 'KG',
    });
    expect(salesDocumentAdapter.patchQuotationItem).not.toHaveBeenCalled();
  });

  it('quantityUnit on: another sales unit sends quantity and unit in the item patch', async () => {
    const resolveUnits = jest.fn().mockResolvedValue({ unitsByMaterial: { M1: 'KG' }, warnings: [] });
    const { useCase, salesDocumentAdapter } = build({
      config: { quantityUnit: { enabled: true } },
      items: [sapItem({ quantityUnit: 'BOA' })],
      resolveUnits,
    });

    await useCase.execute({ event: updateEvent(sameLine), tenantModels });

    expect(salesDocumentAdapter.patchQuotationItem).toHaveBeenCalledWith({
      quotationId: '1', lineNum: 10, quantity: 1, quantityUnit: 'KG',
    });
    expect(salesDocumentAdapter.patchQuotationItemPricing).not.toHaveBeenCalled();
  });

  const twoElements = () => [sapItem({
    pricing: [
      pricing({ rate: 1020, quantity: 1000, step: '10', counter: '1', isManual: false }),
      pricing({ rate: 1.02, step: '11', counter: '2', isManual: true }),
    ],
  })];
  const priceThree = [{ hubspot_id: 'li-1', hs_sku: 'M1', quantity: '1', price: '3' }];

  it('priceUnit off: patches the first (automatic) ZPR0 and rebuilds the link from it, as on main', async () => {
    const { useCase, salesDocumentAdapter } = build({ items: twoElements() });

    await useCase.execute({ event: updateEvent(priceThree), tenantModels });

    expect(salesDocumentAdapter.patchQuotationItemPricing).toHaveBeenCalledWith({
      quotationId: '1', lineNum: 10, step: '10', counter: '1', rate: 3,
    });
    expect(useCase.sapDocumentLinkRepository.updateLines.mock.calls[0][0].lines[0].unitPrice).toBe(1020);
  });

  it('priceUnit on: patches the manual ZPR0 and rebuilds the link from it, also when no unit was found', async () => {
    const resolveUnits = jest.fn().mockResolvedValue({
      unitsByMaterial: {}, warnings: [{ code: 'unit_not_found', material: 'M1', message: 'none' }],
    });
    const { useCase, salesDocumentAdapter } = build({
      config: { priceUnit: { enabled: true } }, items: twoElements(), resolveUnits,
    });

    await useCase.execute({ event: updateEvent(priceThree), tenantModels });

    expect(salesDocumentAdapter.patchQuotationItemPricing).toHaveBeenCalledWith({
      quotationId: '1', lineNum: 10, step: '11', counter: '2', rate: 3,
    });
    expect(useCase.sapDocumentLinkRepository.updateLines.mock.calls[0][0].lines[0].unitPrice).toBe(1.02);
  });

  it('a new line added on edit carries the units', async () => {
    const resolveUnits = jest.fn().mockResolvedValue({ unitsByMaterial: { M1: 'KG', M9: 'UN' }, warnings: [] });
    const { useCase, salesDocumentAdapter } = build({
      config: { priceUnit: { enabled: true }, quantityUnit: { enabled: true } },
      resolveUnits,
    });

    await useCase.execute({
      event: updateEvent([...sameLine, { hubspot_id: 'li-9', hs_sku: 'M9', quantity: '2', price: '4' }]),
      tenantModels,
    });

    expect(resolveUnits.mock.calls[0][0].materials).toEqual(['M1', 'M9']);
    expect(salesDocumentAdapter.createQuotationItem.mock.calls[0][0].item).toMatchObject({
      Material: 'M9',
      RequestedQuantityUnit: 'UN',
      to_PricingElement: [{ ConditionQuantity: '1', ConditionQuantityUnit: 'UN' }],
    });
  });

  it('no unit found: nothing about units is compared or sent, and the warning reaches the audit', async () => {
    const warning = { code: 'unit_not_found', material: 'M1', message: 'No applicable price condition record found for material M1' };
    const resolveUnits = jest.fn().mockResolvedValue({ unitsByMaterial: {}, warnings: [warning] });
    const { useCase, salesDocumentAdapter, logger } = build({
      config: { priceUnit: { enabled: true }, quantityUnit: { enabled: true } },
      items: [sapItem({ quantityUnit: 'BOA', pricing: [pricing({ quantity: 1000 })] })],
      resolveUnits,
    });

    const result = await useCase.execute({ event: updateEvent(sameLine), tenantModels });

    expect(salesDocumentAdapter.patchQuotationItem).not.toHaveBeenCalled();
    expect(salesDocumentAdapter.patchQuotationItemPricing).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ code: 'unit_not_found' }));
    expect(result.sapAudit.auditTrail.response_SAP.warnings).toEqual([warning]);
  });

  it('a SAP rejection of the unit patch surfaces as the error of the event', async () => {
    const resolveUnits = jest.fn().mockResolvedValue({ unitsByMaterial: { M1: 'KG' }, warnings: [] });
    const { useCase, salesDocumentAdapter } = build({
      config: { priceUnit: { enabled: true } },
      items: [sapItem({ pricing: [pricing({ quantity: 1000 })] })],
      resolveUnits,
    });
    salesDocumentAdapter.patchQuotationItemPricing.mockRejectedValue(new Error('SAP refuses the unit change'));

    await expect(useCase.execute({ event: updateEvent(sameLine), tenantModels }))
      .rejects.toThrow('SAP refuses the unit change');
  });

  it('falls back to the link customer when the quotation header has no sold-to party', async () => {
    const resolveUnits = jest.fn().mockResolvedValue({ unitsByMaterial: { M1: 'KG' }, warnings: [] });
    const { useCase } = build({
      config: { quantityUnit: { enabled: true } },
      hdr: { overallStatus: 'A', currency: 'USD', salesOrganization: 'ORG', distributionChannel: '01' },
      resolveUnits,
    });

    await useCase.execute({ event: updateEvent(sameLine), tenantModels });

    expect(resolveUnits.mock.calls[0][0].customer).toBe('100053');
  });
});
