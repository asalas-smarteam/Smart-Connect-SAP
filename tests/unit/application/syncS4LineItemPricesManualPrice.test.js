import { jest } from '@jest/globals';
import SyncS4LineItemPricesByPriceList from '../../../src/application/use-cases/SyncS4LineItemPricesByPriceList.js';
import { resolveManualPrice } from '../../../src/domain/prices/manual-line-item-price.service.js';

const CONTEXT = { tenantModels: {}, tenant: {}, tenantKey: 'multiquimica' };
const PAYLOAD = {
  dealId: '77', customer: '114224', salesOrganization: 'TMDO', distributionChannel: '01',
  lineItems: [{ id: '1', itemCode: '30000593', quantity: 3 }],
};

function build({
  record = { price: '2.5', precio_sap: '0.65' },
  salesAreas = [{ Customer: '114224', SalesOrganization: 'TMDO', DistributionChannel: '01', Division: 'SC', PriceListType: 'ZC' }],
  property = 'precio_sap',
  writable = ['precio_sap'],
  readFailures = [],
  preserveQuantity = false,
} = {}) {
  const hubspotPriceClient = {
    getAccessToken: jest.fn(async () => 'token'),
    readLineItems: jest.fn(async () => ({
      lineItems: readFailures.length > 0 ? [] : [{ id: '1', itemCode: '30000593', properties: record }],
      failures: readFailures,
    })),
    updateLineItems: jest.fn(async () => ({ payload: {}, response: { results: [{ id: '1' }] } })),
    updateDealAmount: jest.fn(async () => ({ payload: {}, response: {} })),
  };
  const notifyLineItemPriceOutcome = jest.fn(async () => {});
  const useCase = new SyncS4LineItemPricesByPriceList({
    credentialRepository: {
      resolveS4PriceListConfig: jest.fn(async () => ({
        conditionType: 'ZPR0', defaultPriceListType: 'ZC', defaultPriceListBySalesArea: {},
        currencyProperty: 'moneda_precio_sap', ...(property ? { sapPriceProperty: property } : {}),
        ...(preserveQuantity ? { preserveQuantity: true } : {}),
      })),
      resolveHubspotCredentials: jest.fn(async () => ({ clientConfigId: 'cfg' })),
      resolveSapCredentials: jest.fn(async () => ({})),
    },
    createPriceListClient: jest.fn(() => ({
      fetchCustomerSalesAreas: jest.fn(async (_customer, area) => (area ? salesAreas : [])),
      fetchConditionCandidates: jest.fn(async () => [{
        conditionRecord: '1', conditionTable: '502', priceListType: 'ZC', material: '30000593',
        conditionRateValue: 0.65, conditionCurrency: 'USD', conditionQuantity: 1,
        conditionQuantityUnit: 'KG', conditionIsDeleted: false,
      }]),
    })),
    hubspotPriceClient,
    buildErrorResponseSnapshot: (error) => ({ message: error.message }),
    buildWebhookSyncErrorEntry: (entry) => entry,
    buildLineItemPriceAudit: (auditTrail) => auditTrail,
    notifyLineItemPriceOutcome,
    dateProvider: () => new Date('2026-12-23T00:00:00.000Z'),
    listWritableLineItemPropertyNames: jest.fn(async () => new Set(writable)),
    logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  });

  return { useCase, hubspotPriceClient, notifyLineItemPriceOutcome };
}

const written = (client) => client.updateLineItems.mock.calls[0][0].enrichedLineItems[0];
const amount = (client) => client.updateDealAmount.mock.calls[0][0].totalAmount;

describe('resolveManualPrice', () => {
  it.each([
    ['2.5', '0.65', 2.5],
    ['1', '0', 1],
    ['0.654', '0.65', 0.654],
    ['0.65', '0.65', null],
    ['0.650', '0.65', null],
    ['0', '0.65', null],
    ['', '0.65', null],
    [null, '0.65', null],
    ['2.5', '', null],
    ['2.5', null, null],
    ['abc', '0.65', null],
  ])('price %s with last SAP price %s gives %s', (currentPrice, lastSapPrice, expected) => {
    expect(resolveManualPrice({ currentPrice, lastSapPrice })).toBe(expected);
  });
});

describe('S4 line item prices: manual price', () => {
  it('keeps the manual price when the quantity changes and uses it for the total', async () => {
    const { useCase, hubspotPriceClient } = build();
    await useCase.execute(PAYLOAD, CONTEXT);

    expect(written(hubspotPriceClient)).toEqual(expect.objectContaining({
      Price: 2.5, keepPrice: true, sapPrice: 0.65, quantity: 3, lineTotal: 7.5,
    }));
    expect(written(hubspotPriceClient).additionalProperties.precio_sap).toBe('0.65');
    expect(amount(hubspotPriceClient)).toBe(7.5);
  });

  it('writes the SAP price on a new line and stores it', async () => {
    const { useCase, hubspotPriceClient } = build({ record: { price: '9', precio_sap: null } });
    await useCase.execute(PAYLOAD, CONTEXT);

    expect(written(hubspotPriceClient).Price).toBe(0.65);
    expect(written(hubspotPriceClient).keepPrice).toBeUndefined();
    expect(written(hubspotPriceClient).additionalProperties.precio_sap).toBe('0.65');
  });

  it('gives the line back to SAP when the seller clears the price', async () => {
    const { useCase, hubspotPriceClient } = build({ record: { price: '0', precio_sap: '0.65' } });
    await useCase.execute(PAYLOAD, CONTEXT);

    expect(written(hubspotPriceClient).Price).toBe(0.65);
  });

  it('keeps the manual price when the customer is not in the sales area', async () => {
    const { useCase, hubspotPriceClient, notifyLineItemPriceOutcome } = build({
      record: { price: '1', precio_sap: '0' }, salesAreas: [],
    });
    await expect(useCase.execute(PAYLOAD, CONTEXT)).rejects.toThrow('is not registered in sales area');

    expect(written(hubspotPriceClient)).toEqual(expect.objectContaining({ Price: 1, keepPrice: true }));
    expect(amount(hubspotPriceClient)).toBe(3);
    expect(notifyLineItemPriceOutcome.mock.calls[0][0].body).toContain('conservan el precio escrito a mano');
  });

  it('still writes 0 on an automatic line when the customer is not in the sales area', async () => {
    const { useCase, hubspotPriceClient, notifyLineItemPriceOutcome } = build({
      record: { price: '0.65', precio_sap: '0.65' }, salesAreas: [],
    });
    await expect(useCase.execute(PAYLOAD, CONTEXT)).rejects.toThrow();

    expect(written(hubspotPriceClient).Price).toBe(0);
    expect(written(hubspotPriceClient).additionalProperties).toEqual({ precio_sap: '0' });
    expect(notifyLineItemPriceOutcome.mock.calls[0][0].body).toContain('se pusieron en 0. Corregí');
  });

  it('writes nothing when the current price cannot be read', async () => {
    const { useCase, hubspotPriceClient } = build({ readFailures: [{ id: '1', reason: 'timeout' }] });
    await expect(useCase.execute(PAYLOAD, CONTEXT)).rejects.toThrow('Could not read the current price');

    expect(hubspotPriceClient.updateLineItems).not.toHaveBeenCalled();
  });

  it.each([
    ['not configured', { property: null }],
    ['missing in the portal', { writable: ['otra'] }],
  ])('works as before when the property is %s', async (_name, options) => {
    const { useCase, hubspotPriceClient } = build(options);
    await useCase.execute(PAYLOAD, CONTEXT);

    expect(hubspotPriceClient.readLineItems).not.toHaveBeenCalled();
    expect(written(hubspotPriceClient).Price).toBe(0.65);
    expect(written(hubspotPriceClient).additionalProperties.precio_sap).toBeUndefined();
  });

  it.each([
    ['not configured', { property: null }],
    ['missing in the portal', { writable: ['otra'] }],
  ])('still writes 0 outside the sales area when the property is %s', async (_name, options) => {
    const { useCase, hubspotPriceClient, notifyLineItemPriceOutcome } = build({ ...options, salesAreas: [] });
    await expect(useCase.execute(PAYLOAD, CONTEXT)).rejects.toThrow('is not registered in sales area');

    expect(hubspotPriceClient.readLineItems).not.toHaveBeenCalled();
    expect(written(hubspotPriceClient)).toEqual({
      id: '1', itemCode: '30000593', quantity: 3, Price: 0, lineTotal: 0, omitDiscount: true,
    });
    expect(amount(hubspotPriceClient)).toBe(0);
    expect(notifyLineItemPriceOutcome.mock.calls[0][0].body)
      .toContain('<p>Los precios de las líneas se pusieron en 0. Corregí la organización de ventas');
  });

  it.each([
    [true, 0, { quantity: 0, keepQuantity: true, lineTotal: 0 }],
    [true, 3, { quantity: 3, keepQuantity: true, lineTotal: 7.5 }],
    [false, 0, { quantity: 1, lineTotal: 2.5 }],
  ])('keeps the manual price with preserveQuantity %s and quantity %s', async (preserveQuantity, quantity, expected) => {
    const { useCase, hubspotPriceClient } = build({ preserveQuantity });
    await useCase.execute({ ...PAYLOAD, lineItems: [{ ...PAYLOAD.lineItems[0], quantity }] }, CONTEXT);

    expect(written(hubspotPriceClient)).toEqual(expect.objectContaining({ Price: 2.5, keepPrice: true, ...expected }));
    expect('keepQuantity' in written(hubspotPriceClient)).toBe(preserveQuantity);
  });

  it('keeps the manual price and the quantity 0 when the customer lacks the sales area', async () => {
    const { useCase, hubspotPriceClient } = build({ salesAreas: [], preserveQuantity: true });
    await expect(
      useCase.execute({ ...PAYLOAD, lineItems: [{ ...PAYLOAD.lineItems[0], quantity: 0 }] }, CONTEXT)
    ).rejects.toThrow('not registered in sales area');

    expect(written(hubspotPriceClient)).toEqual(expect.objectContaining({
      Price: 2.5, keepPrice: true, quantity: 0, keepQuantity: true, lineTotal: 0,
    }));
  });
});
