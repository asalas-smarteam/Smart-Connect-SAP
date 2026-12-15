import { jest } from '@jest/globals';
import { SyncSelectedWarehouseStock } from '#application/use-cases/SyncSelectedWarehouseStock.js';

const config = {
  isActive: true,
  selectedWarehouseProperty: 'bodega_seleccionada',
  stockProperty: 'stock',
};
const context = { tenantModels: {}, tenant: { id: 't' }, tenantKey: 'tenant-key' };

function build({ selector = 'ALM-0002', sapResult, sapError, updateError, clearFails = false } = {}) {
  const hubspotPriceClient = {
    getAccessToken: jest.fn().mockResolvedValue('token'),
    fetchObject: jest.fn().mockResolvedValue({
      id: '55',
      properties: { hs_sku: 'A100', bodega_seleccionada: selector },
    }),
    updateLineItemProperties: jest.fn(async ({ properties }) => {
      if (updateError && properties.stock !== '') throw updateError;
      if (clearFails && properties.stock === '') throw new Error('clear failed');
      return {};
    }),
  };
  const sapPriceClient = {
    fetchItemPrices: jest.fn(async () => {
      if (sapError) throw sapError;
      return sapResult ?? {
        ItemWarehouseInfoCollection: [
          { WarehouseCode: 'ALM-0001', InStock: 3 },
          { WarehouseCode: 'ALM-0002', InStock: 7 },
        ],
      };
    }),
  };
  const credentialRepository = {
    resolveHubspotCredentials: jest.fn().mockResolvedValue({ id: 'h' }),
    resolveSapCredentials: jest.fn().mockResolvedValue({ toObject: () => ({ host: 'sap' }) }),
  };
  const logger = { warn: jest.fn() };
  const useCase = new SyncSelectedWarehouseStock({
    credentialRepository, sapPriceClient, hubspotPriceClient, logger,
  });
  return { useCase, hubspotPriceClient, sapPriceClient, logger };
}

const run = (useCase) => useCase.execute({ lineItemId: '55', config }, context);

describe('SyncSelectedWarehouseStock', () => {
  it('writes the InStock of the chosen warehouse as a string', async () => {
    const { useCase, hubspotPriceClient } = build();
    const result = await run(useCase);

    expect(hubspotPriceClient.updateLineItemProperties).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'token', lineItemId: '55', properties: { stock: '7' } }),
    );
    expect(result.error).toBeUndefined();
    expect(result.written).toBe('7');
  });

  it('reads the selector live from the line item and asks SAP only for warehouse info', async () => {
    const { useCase, hubspotPriceClient, sapPriceClient } = build();
    await run(useCase);

    expect(hubspotPriceClient.fetchObject).toHaveBeenCalledWith(expect.objectContaining({
      objectType: 'line_items',
      objectId: '55',
      properties: expect.arrayContaining(['hs_sku', 'bodega_seleccionada']),
    }));
    expect(sapPriceClient.fetchItemPrices).toHaveBeenCalledWith(expect.objectContaining({
      itemCode: 'A100',
      selectFields: ['ItemWarehouseInfoCollection'],
    }));
  });

  it('does nothing (no write, no SAP) for an empty selector when only a selection is wanted', async () => {
    const { useCase, hubspotPriceClient, sapPriceClient } = build({ selector: '' });
    const result = await useCase.execute(
      { lineItemId: '55', config, onlyWhenSelected: true },
      context,
    );

    expect(result).toEqual({ skipped: true, reason: 'no_selection', lineItemId: '55' });
    expect(sapPriceClient.fetchItemPrices).not.toHaveBeenCalled();
    expect(hubspotPriceClient.updateLineItemProperties).not.toHaveBeenCalled();
  });

  it('still writes the stock for a chosen warehouse when only a selection is wanted', async () => {
    const { useCase, hubspotPriceClient } = build();
    const result = await useCase.execute(
      { lineItemId: '55', config, onlyWhenSelected: true },
      context,
    );

    expect(result.written).toBe('7');
    expect(hubspotPriceClient.updateLineItemProperties).toHaveBeenCalledWith(
      expect.objectContaining({ properties: { stock: '7' } }),
    );
  });

  it('clears the stock and does not call SAP when the selector is empty', async () => {
    const { useCase, hubspotPriceClient, sapPriceClient } = build({ selector: '' });
    const result = await run(useCase);

    expect(sapPriceClient.fetchItemPrices).not.toHaveBeenCalled();
    expect(hubspotPriceClient.updateLineItemProperties).toHaveBeenCalledWith(
      expect.objectContaining({ properties: { stock: '' } }),
    );
    expect(result.error).toBeUndefined();
  });

  it('clears the stock with a warning when the item has no row for the warehouse', async () => {
    const { useCase, hubspotPriceClient, logger } = build({
      sapResult: { ItemWarehouseInfoCollection: [{ WarehouseCode: 'ALM-0001', InStock: 3 }] },
    });
    const result = await run(useCase);

    expect(hubspotPriceClient.updateLineItemProperties).toHaveBeenCalledWith(
      expect.objectContaining({ properties: { stock: '' } }),
    );
    expect(result.warning).toBe('selected_warehouse_not_in_item');
    expect(result.error).toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('writes 0 only when SAP reports InStock 0 for a found row', async () => {
    const { useCase, hubspotPriceClient } = build({
      sapResult: { ItemWarehouseInfoCollection: [{ WarehouseCode: 'ALM-0002', InStock: 0 }] },
    });
    await run(useCase);

    expect(hubspotPriceClient.updateLineItemProperties).toHaveBeenCalledWith(
      expect.objectContaining({ properties: { stock: '0' } }),
    );
  });

  it('returns the error and attempts a clear when SAP fails', async () => {
    const sapError = new Error('SAP down');
    const { useCase, hubspotPriceClient } = build({ sapError });
    const result = await run(useCase);

    expect(result.error).toBe(sapError);
    expect(result.warning).toBe('selected_warehouse_stock_failed');
    expect(hubspotPriceClient.updateLineItemProperties).toHaveBeenCalledWith(
      expect.objectContaining({ properties: { stock: '' } }),
    );
  });

  it('still returns the SAP error when the best-effort clear also fails', async () => {
    const sapError = new Error('SAP down');
    const { useCase } = build({ sapError, clearFails: true });
    const result = await run(useCase);

    expect(result.error).toBe(sapError);
    expect(result.warning).toBe('selected_warehouse_stock_failed');
  });

  it('returns the error with a warning when the HubSpot update fails', async () => {
    const updateError = new Error('HubSpot 500');
    const { useCase } = build({ updateError });
    const result = await run(useCase);

    expect(result.error).toBe(updateError);
    expect(result.warning).toBe('selected_warehouse_stock_failed');
  });

  it('skips successfully when the config is not active', async () => {
    const { useCase, hubspotPriceClient, sapPriceClient } = build();
    const result = await useCase.execute(
      { lineItemId: '55', config: { isActive: false } },
      context,
    );

    expect(result.skipped).toBe(true);
    expect(result.error).toBeUndefined();
    expect(sapPriceClient.fetchItemPrices).not.toHaveBeenCalled();
    expect(hubspotPriceClient.updateLineItemProperties).not.toHaveBeenCalled();
  });
});
