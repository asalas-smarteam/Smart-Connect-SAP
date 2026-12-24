import { jest } from '@jest/globals';

const batchUpdateLineItems = jest.fn(async () => ({ results: [] }));

jest.unstable_mockModule('../../../src/infrastructure/hubspot/hubspotClient.js', () => ({
  batchUpdateLineItems,
}));

const { HubspotLineItemPriceClient } = await import('../../../src/infrastructure/external-services/HubspotLineItemPriceClient.js');

describe('HubspotLineItemPriceClient.updateLineItems with keepPrice', () => {
  it('does not send the price of a manual line and sends it for the rest', async () => {
    await new HubspotLineItemPriceClient().updateLineItems({
      token: 't',
      tenantKey: 'x',
      enrichedLineItems: [
        { id: '1', Price: 2.505, keepPrice: true, quantity: 3, omitDiscount: true, additionalProperties: { precio_sap: '0.65' } },
        { id: '2', Price: 0.65, quantity: 1, omitDiscount: true },
      ],
    });

    expect(batchUpdateLineItems.mock.calls[0][1]).toEqual({
      inputs: [
        { id: '1', properties: { quantity: '3', precio_sap: '0.65' } },
        { id: '2', properties: { price: '0.65', quantity: '1' } },
      ],
    });
  });
});
