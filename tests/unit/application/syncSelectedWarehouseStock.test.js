import { jest } from '@jest/globals';
import { SyncSelectedWarehouseStock } from '#application/use-cases/SyncSelectedWarehouseStock.js';

const config = {
  isActive: true,
  selectedWarehouseProperty: 'bodega_seleccionada',
  stockProperty: 'stock',
};
const context = { tenantModels: {}, tenant: { id: 't' }, tenantKey: 'tenant-key' };

function build({
  selector = 'ALM-0002', selectors, fetchError, sapResult, sapError, updateError, clearFails = false,
} = {}) {
  const sequence = selectors ?? [selector];
  let reads = 0;
  const hubspotPriceClient = {
    getAccessToken: jest.fn().mockResolvedValue('token'),
    fetchObject: jest.fn(async () => {
      const value = sequence[Math.min(reads, sequence.length - 1)];
      reads += 1;
      if (fetchError && reads === fetchError.onRead) throw fetchError.error;
      return { id: '55', properties: { hs_sku: 'A100', bodega_seleccionada: value } };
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
  const logger = { warn: jest.fn(), info: jest.fn() };
  const sleeps = [];
  const sleeper = jest.fn(async (ms) => { sleeps.push(ms); });
  const useCase = new SyncSelectedWarehouseStock({
    credentialRepository, sapPriceClient, hubspotPriceClient, logger, sleeper,
  });
  return { useCase, hubspotPriceClient, sapPriceClient, logger, sleeps, sleeper };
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

  describe('creation re-read (onlyWhenSelected)', () => {
    const creation = (useCase) => useCase.execute(
      { lineItemId: '55', config, onlyWhenSelected: true },
      context,
    );

    it('writes the stock when the selector shows up on the first re-read', async () => {
      const { useCase, hubspotPriceClient, sleeps, logger } = build({ selectors: ['', 'ALM-0002'] });
      const result = await creation(useCase);

      expect(result.written).toBe('7');
      expect(sleeps).toEqual([1000]);
      expect(hubspotPriceClient.fetchObject).toHaveBeenCalledTimes(2);
      expect(result.selection).toEqual({
        outcome: 'found_on_reread', attempts: 2, rereads: 1, waitedMs: 1000, delaysMs: [1000],
      });
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({
        tenantKey: 'tenant-key', lineItemId: '55', attempts: 2, waitedMs: 1000,
      }));
    });

    it('writes the stock when the selector shows up on the second re-read', async () => {
      const { useCase, sleeps } = build({ selectors: ['', '', 'ALM-0002'] });
      const result = await creation(useCase);

      expect(result.written).toBe('7');
      expect(sleeps).toEqual([1000, 1500]);
      expect(result.selection).toEqual({
        outcome: 'found_on_reread', attempts: 3, rereads: 2, waitedMs: 2500, delaysMs: [1000, 1500],
      });
    });

    it('skips without writing or calling SAP when every read is empty', async () => {
      const {
        useCase, hubspotPriceClient, sapPriceClient, sleeps, logger,
      } = build({ selector: '' });
      const result = await creation(useCase);

      expect(result).toEqual({
        skipped: true,
        reason: 'no_selection_after_retries',
        lineItemId: '55',
        selection: {
          outcome: 'no_selection_after_retries',
          attempts: 3,
          rereads: 2,
          waitedMs: 2500,
          delaysMs: [1000, 1500],
        },
      });
      expect(hubspotPriceClient.fetchObject).toHaveBeenCalledTimes(3);
      expect(sleeps).toEqual([1000, 1500]);
      expect(sapPriceClient.fetchItemPrices).not.toHaveBeenCalled();
      expect(hubspotPriceClient.updateLineItemProperties).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({
        tenantKey: 'tenant-key', lineItemId: '55', attempts: 3, waitedMs: 2500,
      }));
    });

    it('does not wait when the selector is there on the first read', async () => {
      const { useCase, sleeps } = build();
      const result = await creation(useCase);

      expect(sleeps).toEqual([]);
      expect(result.selection).toEqual({
        outcome: 'found_on_first_read', attempts: 1, rereads: 0, waitedMs: 0, delaysMs: [],
      });
    });

    it('returns the error contract when a re-read fails', async () => {
      const error = new Error('HubSpot 500');
      const { useCase, hubspotPriceClient } = build({
        selector: '', fetchError: { onRead: 2, error },
      });
      const result = await creation(useCase);

      expect(result.error).toBe(error);
      expect(result.warning).toBe('selected_warehouse_stock_failed');
      expect(hubspotPriceClient.fetchObject).toHaveBeenCalledTimes(2);
    });
  });

  it('clears an empty selector immediately on a property change, with no wait or re-read', async () => {
    const { useCase, hubspotPriceClient, sapPriceClient, sleeper } = build({ selector: '' });
    const result = await run(useCase);

    expect(sleeper).not.toHaveBeenCalled();
    expect(hubspotPriceClient.fetchObject).toHaveBeenCalledTimes(1);
    expect(sapPriceClient.fetchItemPrices).not.toHaveBeenCalled();
    expect(hubspotPriceClient.updateLineItemProperties).toHaveBeenCalledWith(
      expect.objectContaining({ properties: { stock: '' } }),
    );
    expect(result).toEqual({ written: '', lineItemId: '55' });
    expect(result).not.toHaveProperty('selection');
  });

  it('defaults the re-read delays to 1000 and 1500 ms', async () => {
    const hubspotPriceClient = {
      getAccessToken: jest.fn().mockResolvedValue('token'),
      fetchObject: jest.fn().mockResolvedValue({ properties: { bodega_seleccionada: '' } }),
      updateLineItemProperties: jest.fn(),
    };
    const useCase = new SyncSelectedWarehouseStock({
      credentialRepository: { resolveHubspotCredentials: jest.fn().mockResolvedValue({}) },
      sapPriceClient: {},
      hubspotPriceClient,
    });
    const spy = jest.spyOn(globalThis, 'setTimeout').mockImplementation((fn) => { fn(); return 0; });

    try {
      const result = await useCase.execute(
        { lineItemId: '55', config, onlyWhenSelected: true },
        context,
      );

      expect(result.selection.delaysMs).toEqual([1000, 1500]);
      expect(spy.mock.calls.map(([, ms]) => ms)).toEqual([1000, 1500]);
    } finally {
      spy.mockRestore();
    }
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
