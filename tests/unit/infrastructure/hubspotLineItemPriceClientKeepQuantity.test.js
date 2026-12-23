import { jest } from '@jest/globals';

const batchUpdateLineItems = jest.fn(async () => ({ results: [] }));

jest.unstable_mockModule('../../../src/infrastructure/hubspot/hubspotClient.js', () => ({
  batchUpdateLineItems,
}));

const { HubspotLineItemPriceClient } = await import('../../../src/infrastructure/external-services/HubspotLineItemPriceClient.js');

const propertiesSent = async (lineItem) => {
  batchUpdateLineItems.mockClear();
  await new HubspotLineItemPriceClient().updateLineItems({
    token: 'token', enrichedLineItems: [{ id: '1', Price: 5, omitDiscount: true, ...lineItem }], tenantKey: 'tenant_1',
  });

  return batchUpdateLineItems.mock.calls[0][1].inputs[0].properties;
};

describe('HubspotLineItemPriceClient quantity', () => {
  // The default rule, shared with SAP B1: nothing sets keepQuantity there.
  it.each([
    [0, '1'],
    [-2, '1'],
    [3, '3'],
    [undefined, '1'],
  ])('writes quantity %j as %j when keepQuantity is not set', async (quantity, expected) => {
    expect((await propertiesSent({ quantity })).quantity).toBe(expected);
    expect((await propertiesSent({ quantity, keepQuantity: false })).quantity).toBe(expected);
  });

  it.each([[0], [-2], [3]])('does not write the quantity %j when keepQuantity is true', async (quantity) => {
    const properties = await propertiesSent({ quantity, keepQuantity: true });

    expect(properties).not.toHaveProperty('quantity');
    expect(properties.price).toBe('5');
  });
});
