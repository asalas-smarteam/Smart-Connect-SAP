import { jest } from '@jest/globals';
import { S4SalesDocumentAdapter } from '../../../src/infrastructure/sap/salesDocuments/S4SalesDocumentAdapter.js';

function buildAdapter(response = {}) {
  const request = jest.fn().mockResolvedValue(response);
  return { adapter: new S4SalesDocumentAdapter({ transport: { request } }), request };
}

describe('S4SalesDocumentAdapter.getQuotation unit fields', () => {
  it('reads the units, the manual flag and the sales area, keeping both ZPR0 elements apart', async () => {
    const { adapter } = buildAdapter({
      SalesQuotation: '20000123',
      OverallSDProcessStatus: 'A',
      TransactionCurrency: 'USD',
      SoldToParty: '100053',
      SalesOrganization: 'ORG',
      DistributionChannel: '01',
      to_Item: { results: [{
        SalesQuotationItem: '10',
        Material: 'M1',
        RequestedQuantity: '1',
        RequestedQuantityUnit: 'BOA',
        to_PricingElement: { results: [
          { ConditionType: 'ZPR0', ConditionRateValue: '1020', ConditionQuantity: '1000', ConditionQuantityUnit: 'KG', ConditionIsManuallyChanged: false, PricingProcedureStep: '10', PricingProcedureCounter: '1' },
          { ConditionType: 'ZPR0', ConditionRateValue: '1.02', ConditionQuantity: '1', ConditionQuantityUnit: 'KG', ConditionIsManuallyChanged: true, PricingProcedureStep: '11', PricingProcedureCounter: '2' },
        ] },
      }] },
    });

    const { header, items } = await adapter.getQuotation({ quotationId: '20000123' });

    expect(header).toMatchObject({ soldToParty: '100053', salesOrganization: 'ORG', distributionChannel: '01' });
    expect(items[0].quantityUnit).toBe('BOA');
    expect(items[0].pricing).toEqual([
      expect.objectContaining({ rate: 1020, quantity: 1000, quantityUnit: 'KG', isManual: false, step: '10' }),
      expect.objectContaining({ rate: 1.02, quantity: 1, quantityUnit: 'KG', isManual: true, step: '11', counter: '2' }),
    ]);
  });

  it('treats a missing unit or flag as unknown, not as a value', async () => {
    const { adapter } = buildAdapter({
      SalesQuotation: '1',
      to_Item: { results: [{ SalesQuotationItem: '10', to_PricingElement: { results: [{ ConditionType: 'ZPR0' }] } }] },
    });

    const { items } = await adapter.getQuotation({ quotationId: '1' });

    expect(items[0].quantityUnit).toBeNull();
    expect(items[0].pricing[0]).toMatchObject({ quantity: null, quantityUnit: null, isManual: false });
  });
});

describe('S4SalesDocumentAdapter patches with units', () => {
  it('patchQuotationItem sends only the quantity when no unit is given (as before)', async () => {
    const { adapter, request } = buildAdapter();
    await adapter.patchQuotationItem({ quotationId: '1', lineNum: 10, quantity: 2 });

    expect(request.mock.calls[0][0].body).toEqual({ RequestedQuantity: '2' });
  });

  it('patchQuotationItem sends the unit with the quantity', async () => {
    const { adapter, request } = buildAdapter();
    await adapter.patchQuotationItem({ quotationId: '1', lineNum: 10, quantity: 2, quantityUnit: 'KG' });

    expect(request.mock.calls[0][0].body).toEqual({ RequestedQuantity: '2', RequestedQuantityUnit: 'KG' });
  });

  it('patchQuotationItemPricing sends only the rate when no unit is given (as before)', async () => {
    const { adapter, request } = buildAdapter();
    await adapter.patchQuotationItemPricing({ quotationId: '1', lineNum: 10, step: '11', counter: '2', rate: 1.02 });

    expect(request.mock.calls[0][0].body).toEqual({ ConditionRateValue: '1.02' });
  });

  it('patchQuotationItemPricing sends the pricing unit with the rate', async () => {
    const { adapter, request } = buildAdapter();
    await adapter.patchQuotationItemPricing({
      quotationId: '1', lineNum: 10, step: '11', counter: '2', rate: 1.02, conditionQuantity: 1, conditionQuantityUnit: 'KG',
    });

    expect(request.mock.calls[0][0].body).toEqual({
      ConditionRateValue: '1.02', ConditionQuantity: '1', ConditionQuantityUnit: 'KG',
    });
  });

  it('lets a SAP rejection of the unit patch surface as the transport error', async () => {
    const request = jest.fn().mockRejectedValue(new Error('SAP: unit cannot be changed'));
    const adapter = new S4SalesDocumentAdapter({ transport: { request } });

    await expect(adapter.patchQuotationItemPricing({
      quotationId: '1', lineNum: 10, step: '11', counter: '2', rate: 1, conditionQuantity: 1, conditionQuantityUnit: 'KG',
    })).rejects.toThrow('unit cannot be changed');
  });
});
