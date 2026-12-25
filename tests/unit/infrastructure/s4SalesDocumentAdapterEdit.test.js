import { jest } from '@jest/globals';
import {
  S4SalesDocumentAdapter,
  buildQuotationItemKey,
  buildQuotationItemPricingKey,
  quoteODataString,
} from '../../../src/infrastructure/sap/salesDocuments/S4SalesDocumentAdapter.js';

const QUOTATION_ID = '20000123';

function buildAdapter(response = {}) {
  const request = jest.fn().mockResolvedValue(response);
  return { adapter: new S4SalesDocumentAdapter({ transport: { request } }), request };
}

describe('OData key helpers', () => {
  it('escapes single quotes by doubling them', () => {
    expect(quoteODataString("A'B")).toBe("'A''B'");
  });

  it('zero-pads the item number to the six digits used when creating items', () => {
    expect(buildQuotationItemKey(QUOTATION_ID, 10)).toBe(
      "A_SalesQuotationItem(SalesQuotation='20000123',SalesQuotationItem='000010')"
    );
    expect(buildQuotationItemKey(QUOTATION_ID, '000020')).toContain("SalesQuotationItem='000020'");
  });

  it('keeps the pricing step and counter exactly as SAP returned them', () => {
    expect(buildQuotationItemPricingKey(QUOTATION_ID, 10, { step: '11', counter: '1' })).toBe(
      "A_SalesQuotationItemPrcgElmnt(SalesQuotation='20000123',SalesQuotationItem='000010',PricingProcedureStep='11',PricingProcedureCounter='1')"
    );
  });

  it('rejects an empty quotation id', () => {
    expect(() => buildQuotationItemKey('', 10)).toThrow(/quotation id/i);
  });
});

describe('S4SalesDocumentAdapter.getQuotation', () => {
  const raw = {
    SalesQuotation: QUOTATION_ID,
    OverallSDProcessStatus: 'A',
    TransactionCurrency: 'USD',
    LastChangeDateTime: '2026-12-17T10:00:00.000Z',
    to_Item: [
      {
        SalesQuotationItem: '10',
        Material: 'A01',
        Plant: '1000',
        RequestedQuantity: '1.000',
        SDProcessStatus: 'A',
        SalesDocumentRjcnReason: '',
        to_PricingElement: [
          { ConditionType: 'ZPR0', ConditionRateValue: '10.00', ConditionCurrency: 'USD', PricingProcedureStep: '11', PricingProcedureCounter: '1' },
          { ConditionType: 'MWST', ConditionRateValue: '12.000', ConditionCurrency: '', PricingProcedureStep: '900', PricingProcedureCounter: '1' },
        ],
      },
    ],
  };

  it('reads the quotation with its items and pricing elements expanded', async () => {
    const { adapter, request } = buildAdapter(raw);

    await adapter.getQuotation({ quotationId: QUOTATION_ID });

    expect(request).toHaveBeenCalledWith({
      method: 'get',
      path: "/API_SALES_QUOTATION_SRV/A_SalesQuotation('20000123')",
      query: { $expand: 'to_Item,to_Item/to_PricingElement' },
    });
  });

  it('normalizes header, items and pricing', async () => {
    const { adapter } = buildAdapter(raw);

    const result = await adapter.getQuotation({ quotationId: QUOTATION_ID });

    expect(result.header).toEqual({
      id: QUOTATION_ID,
      overallStatus: 'A',
      currency: 'USD',
      lastChangeDateTime: '2026-12-17T10:00:00.000Z',
      soldToParty: null,
      salesOrganization: null,
      distributionChannel: null,
    });
    expect(result.items).toEqual([
      {
        lineNum: 10,
        material: 'A01',
        plant: '1000',
        quantity: 1,
        quantityUnit: null,
        status: 'A',
        rejectionReason: null,
        pricing: [
          {
            conditionType: 'ZPR0', rate: 10, currency: 'USD', step: '11', counter: '1', quantity: null, quantityUnit: null, isManual: false,
          },
          {
            conditionType: 'MWST', rate: 12, currency: null, step: '900', counter: '1', quantity: null, quantityUnit: null, isManual: false,
          },
        ],
      },
    ]);
  });

  it('reads expanded collections wrapped in results and tolerates a missing body', async () => {
    const wrapped = { ...raw, to_Item: { results: raw.to_Item } };
    expect((await buildAdapter(wrapped).adapter.getQuotation({ quotationId: QUOTATION_ID })).items).toHaveLength(1);

    const empty = await buildAdapter(null).adapter.getQuotation({ quotationId: QUOTATION_ID });
    expect(empty.items).toEqual([]);
    expect(empty.header.overallStatus).toBeNull();
  });
});

describe('S4SalesDocumentAdapter update primitives', () => {
  it('patches the quantity of an item as a decimal string', async () => {
    const { adapter, request } = buildAdapter();

    await adapter.patchQuotationItem({ quotationId: QUOTATION_ID, lineNum: 10, quantity: 3 });

    expect(request).toHaveBeenCalledWith({
      method: 'patch',
      path: "/API_SALES_QUOTATION_SRV/A_SalesQuotationItem(SalesQuotation='20000123',SalesQuotationItem='000010')",
      body: { RequestedQuantity: '3' },
    });
  });

  it('patches the existing price condition element, never creates one', async () => {
    const { adapter, request } = buildAdapter();

    await adapter.patchQuotationItemPricing({
      quotationId: QUOTATION_ID,
      lineNum: 20,
      step: '11',
      counter: '1',
      rate: 17.5,
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      method: 'patch',
      path: "/API_SALES_QUOTATION_SRV/A_SalesQuotationItemPrcgElmnt(SalesQuotation='20000123',SalesQuotationItem='000020',PricingProcedureStep='11',PricingProcedureCounter='1')",
      body: { ConditionRateValue: '17.5' },
    });
  });

  it('creates an item (with its deep pricing element) under the quotation, carrying the document key', async () => {
    const { adapter, request } = buildAdapter({ SalesQuotationItem: '000030' });
    const item = { SalesQuotationItem: '000030', Material: 'A03', to_PricingElement: [{ ConditionType: 'ZPR0' }] };

    await adapter.createQuotationItem({ quotationId: QUOTATION_ID, item });

    // The service rejects an item POST whose body lacks the document key ("Falta ID de documento
    // de ventas"), even though the navigation URL already names the quotation.
    expect(request).toHaveBeenCalledWith({
      method: 'post',
      path: "/API_SALES_QUOTATION_SRV/A_SalesQuotation('20000123')/to_Item",
      body: { SalesQuotation: QUOTATION_ID, ...item },
    });
  });

  it('deletes an item', async () => {
    const { adapter, request } = buildAdapter();

    await adapter.deleteQuotationItem({ quotationId: QUOTATION_ID, lineNum: 30 });

    expect(request).toHaveBeenCalledWith({
      method: 'delete',
      path: "/API_SALES_QUOTATION_SRV/A_SalesQuotationItem(SalesQuotation='20000123',SalesQuotationItem='000030')",
    });
  });
});
