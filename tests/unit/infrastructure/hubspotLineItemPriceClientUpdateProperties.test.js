import { jest } from '@jest/globals';

const batchUpdateLineItems = jest.fn();

jest.unstable_mockModule('../../../src/infrastructure/hubspot/hubspotClient.js', () => ({
  batchUpdateLineItems,
}));

const { HubspotLineItemPriceClient } = await import('../../../src/infrastructure/external-services/HubspotLineItemPriceClient.js');

describe('HubspotLineItemPriceClient.updateLineItemProperties', () => {
  beforeEach(() => {
    batchUpdateLineItems.mockReset();
  });

  it('sends one input with only the given properties', async () => {
    batchUpdateLineItems.mockResolvedValue({ results: [{ id: '1' }] });

    const result = await new HubspotLineItemPriceClient().updateLineItemProperties({
      token: 'hubspot-token',
      lineItemId: '1',
      properties: { stock: '7' },
    });

    expect(batchUpdateLineItems).toHaveBeenCalledTimes(1);
    const [token, payload] = batchUpdateLineItems.mock.calls[0];
    expect(token).toBe('hubspot-token');
    expect(payload).toEqual({ inputs: [{ id: '1', properties: { stock: '7' } }] });
    expect(payload.inputs[0].properties).not.toHaveProperty('price');
    expect(payload.inputs[0].properties).not.toHaveProperty('quantity');
    expect(result.payload).toEqual(payload);
  });

  it('writes an empty string to clear a property', async () => {
    batchUpdateLineItems.mockResolvedValue({ results: [] });

    await new HubspotLineItemPriceClient().updateLineItemProperties({
      token: 't',
      lineItemId: '2',
      properties: { stock: '' },
    });

    expect(batchUpdateLineItems.mock.calls[0][1]).toEqual({
      inputs: [{ id: '2', properties: { stock: '' } }],
    });
  });

  it('retries once and then rethrows when HubSpot keeps failing', async () => {
    batchUpdateLineItems.mockRejectedValue(new Error('hubspot down'));

    await expect(
      new HubspotLineItemPriceClient().updateLineItemProperties({
        token: 't',
        lineItemId: '3',
        properties: { stock: '1' },
      }),
    ).rejects.toThrow('hubspot down');
    expect(batchUpdateLineItems).toHaveBeenCalledTimes(2);
  });
});
