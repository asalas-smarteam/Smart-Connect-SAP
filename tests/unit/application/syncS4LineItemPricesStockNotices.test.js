import { jest } from '@jest/globals';
import SyncS4LineItemPricesByPriceList from '../../../src/application/use-cases/SyncS4LineItemPricesByPriceList.js';
import { createSapCallRecorder } from '../../../src/infrastructure/sap/sapCallRecorder.js';
import { normalizeSelectedWarehouseStockConfig } from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

const CANDIDATES = [{
  conditionRecord: '1',
  conditionTable: '502',
  priceListType: 'ZC',
  material: 'MAT1',
  conditionRateValue: 2,
  conditionCurrency: 'USD',
  conditionQuantity: 1,
  conditionQuantityUnit: 'EA',
  conditionIsDeleted: false,
}];

const configWith = (stockNotices) => normalizeSelectedWarehouseStockConfig({
  isActive: true,
  allowedWarehousesByPlant: { P100: ['W01'] },
  autoStock: { isActive: true },
  ...(stockNotices ? { stockNotices } : {}),
});

const BOTH = configWith({ noStock: { enabled: true }, unavailable: { enabled: true } });
const WRITABLE = new Set(['stock_total', 'lotes_detalle']);

// MAT1 has stock; MAT2 and MAT3 have none.
const ROWS = {
  stockRows: [{
    Material: 'MAT1',
    Plant: 'P100',
    StorageLocation: 'W01',
    Batch: 'B-001',
    InventorySpecialStockType: '',
    InventoryStockType: '01',
    MatlWrhsStkQtyInMatlBaseUnit: '26000',
  }],
  batchRows: [{ Material: 'MAT1', Batch: 'B-001', ShelfLifeExpirationDate: '2028-12-01T00:00:00.000Z' }],
};

function build({
  config = BOTH,
  batchError = null,
  history = null,
  notifier = jest.fn(async () => true),
  candidates = CANDIDATES,
  sapDownError = null,
} = {}) {
  const updateLineItems = jest.fn(async () => ({ payload: {}, response: { results: [{ id: '1' }] } }));
  const logger = { warn: jest.fn(), info: jest.fn() };
  const useCase = new SyncS4LineItemPricesByPriceList({
    credentialRepository: {
      resolveS4PriceListConfig: jest.fn(async () => ({
        conditionType: 'ZPR0', currencyProperty: 'cur', defaultPriceListType: 'ZA', defaultPriceListBySalesArea: {},
      })),
      resolveHubspotCredentials: jest.fn(async () => ({})),
      resolveSapCredentials: jest.fn(async () => ({ serviceLayerBaseUrl: 'https://sap' })),
    },
    createPriceListClient: () => ({
      fetchCustomerSalesAreas: async () => {
        if (sapDownError) {
          throw sapDownError;
        }

        return [{
          Customer: 'C1', SalesOrganization: 'P100', DistributionChannel: '01', Division: 'SC', PriceListType: 'ZC',
        }];
      },
      fetchConditionCandidates: async () => candidates,
    }),
    hubspotPriceClient: {
      getAccessToken: async () => 'token',
      updateLineItems,
      updateDealAmount: async () => ({ payload: {}, response: {} }),
    },
    buildErrorResponseSnapshot: (error) => ({ message: error.message }),
    buildWebhookSyncErrorEntry: (entry) => entry,
    buildLineItemPriceAudit: (trail) => trail,
    createSapCallRecorder,
    notifyLineItemPriceOutcome: notifier,
    dateProvider: () => new Date('2026-12-14T10:00:00.000Z'),
    logger,
    listWritableLineItemPropertyNames: async () => WRITABLE,
    selectedWarehouseConfigRepository: { getConfig: jest.fn(async () => config) },
    selectedWarehouseStockResolver: { resolveStock: jest.fn(async () => new Map()) },
    selectedWarehouseBatchResolver: {
      resolveBatchRows: jest.fn(async () => {
        if (batchError) {
          throw batchError;
        }
        return ROWS;
      }),
    },
    ...(history ? { stockNoticeHistory: history } : {}),
  });

  return { useCase, updateLineItems, notifier, logger };
}

const CONTEXT = { tenantModels: {}, tenant: {}, tenantKey: 'tenant-a' };
const line = (id, itemCode) => ({ id, itemCode, quantity: 1, properties: {} });
const payload = (lineItems) => ({
  dealId: '77', customer: 'C1', salesOrganization: 'p100', distributionChannel: '01', lineItems,
});

const stockBodies = (notifier) => notifier.mock.calls
  .map(([call]) => call.body)
  .filter((body) => typeof body === 'string' && body.includes('Inventario:'));
const noticeOf = (result) => result.audit.rounds[0].selectedWarehouseStock.stockNotice;
const timeout = () => Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
const httpError = (status) => Object.assign(new Error(`Request failed with status code ${status}`), {
  response: { status },
});

describe('INV-09: SAP answered and the product has no available stock', () => {
  it('writes ONE note for the event, listing each product once, however many lines carry it', async () => {
    const { useCase, notifier, updateLineItems } = build();

    const result = await useCase.execute(
      payload([line('1', 'MAT1'), line('2', 'MAT2'), line('3', 'MAT2'), line('4', 'MAT3')]),
      CONTEXT
    );

    const bodies = stockBodies(notifier);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('<strong>MAT2</strong>, <strong>MAT3</strong>');
    expect(bodies[0]).toContain('sin stock disponible');
    expect(bodies[0]).toContain('sociedad P100');
    expect(bodies[0]).not.toContain('MAT1');
    expect(notifier).toHaveBeenCalledWith(expect.objectContaining({
      dealId: '77', tenantKey: 'tenant-a', token: 'token',
    }));
    expect(noticeOf(result)).toEqual(expect.objectContaining({
      kind: 'noStock', plant: 'P100', products: ['MAT2', 'MAT3'], noteWritten: true,
    }));

    // The stock and the price are written exactly as without the notice: total 0 and empty detail.
    const properties = updateLineItems.mock.calls[0][0].enrichedLineItems.map((item) => item.warehouseStockProperties);
    expect(properties).toEqual([
      { stock_total: 26000, lotes_detalle: 'P100 - W01 - B-001 - vence 2028-12-01 - 26,000' },
      { stock_total: 0, lotes_detalle: '' },
      { stock_total: 0, lotes_detalle: '' },
      { stock_total: 0, lotes_detalle: '' },
    ]);
  });

  it('writes no note when every product has stock', async () => {
    const { useCase, notifier } = build();

    const result = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
    expect(noticeOf(result)).toEqual(expect.objectContaining({ kind: null, products: [], signature: '' }));
  });

  it('also covers the lines the price sync skipped (no price at all), still one note', async () => {
    const { useCase, notifier } = build({ candidates: [] });

    await expect(useCase.execute(payload([line('1', 'MAT2'), line('2', 'MAT3')]), CONTEXT))
      .rejects.toThrow('No line item prices could be resolved');

    expect(stockBodies(notifier)).toHaveLength(1);
    expect(stockBodies(notifier)[0]).toContain('<strong>MAT2</strong>, <strong>MAT3</strong>');
  });

  it('does not write it when only the "unavailable" notice is on', async () => {
    const { useCase, notifier } = build({ config: configWith({ unavailable: { enabled: true } }) });

    await useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
  });
});

describe('INV-10: SAP did not answer', () => {
  it.each([
    ['a timeout', timeout()],
    ['a refused connection', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
    ['a 503', httpError(503)],
    ['a 500', httpError(500)],
  ])('writes the unavailable note with %s, keeps the price and the existing stock, and does not block', async (_name, error) => {
    const { useCase, notifier, updateLineItems } = build({ batchError: error });

    const result = await useCase.execute(payload([line('1', 'MAT1'), line('2', 'MAT2')]), CONTEXT);

    const bodies = stockBodies(notifier);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('no disponible por el momento');
    expect(bodies[0]).toContain('puede no estar al día');
    expect(bodies[0]).toContain('<strong>MAT1</strong>, <strong>MAT2</strong>');
    expect(bodies[0]).not.toContain('sin stock disponible');

    // The price is written as always...
    expect(updateLineItems).toHaveBeenCalledTimes(1);
    const sent = updateLineItems.mock.calls[0][0].enrichedLineItems;
    expect(sent.map((item) => item.Price)).toEqual([2, 2]);
    // ...and the stock properties are neither cleared nor written as 0: they are not sent at all.
    expect(sent.every((item) => item.warehouseStockProperties === undefined)).toBe(true);

    expect(result.data.lineItems).toHaveLength(2);
    expect(noticeOf(result)).toEqual(expect.objectContaining({ kind: 'unavailable', noteWritten: true }));
    expect(result.audit.rounds[0].selectedWarehouseStock.error).toEqual({ message: error.message });
  });

  it('is one note for the event even with many lines of the same product', async () => {
    const { useCase, notifier } = build({ batchError: timeout() });

    await useCase.execute(payload([line('1', 'MAT1'), line('2', 'MAT1'), line('3', 'MAT1')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(1);
    expect(stockBodies(notifier)[0]).toContain('la línea de <strong>MAT1</strong>');
  });

  it('does not call a 4xx "SAP is down": no note, and the failure is handled as it is today', async () => {
    const { useCase, notifier, updateLineItems } = build({ batchError: httpError(400) });

    const result = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
    expect(updateLineItems).toHaveBeenCalledTimes(1);
    expect(result.audit.rounds[0].selectedWarehouseStock).toEqual({
      warnings: [], error: { message: 'Request failed with status code 400' },
    });
  });

  it('does not call a code bug "SAP is down"', async () => {
    const { useCase, notifier } = build({ batchError: new TypeError('x is not a function') });

    await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
  });

  it('does not write it when only the "noStock" notice is on', async () => {
    const { useCase, notifier } = build({
      config: configWith({ noStock: { enabled: true } }), batchError: timeout(),
    });

    const result = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
    // Same audit as without the option.
    expect(result.audit.rounds[0].selectedWarehouseStock).toEqual({
      warnings: [], error: { message: 'timeout of 30000ms exceeded' },
    });
  });
});

describe('SAP down so completely that the price cannot be read either', () => {
  it('fails as it does today: only the price failure note goes out, no stock notice and no stock read', async () => {
    const { useCase, notifier, updateLineItems } = build({ sapDownError: timeout() });

    await expect(useCase.execute(payload([line('1', 'MAT1')]), CONTEXT)).rejects.toThrow('timeout of 30000ms exceeded');

    expect(stockBodies(notifier)).toHaveLength(0);
    expect(notifier).toHaveBeenCalledTimes(1);
    expect(notifier.mock.calls[0][0].body).toContain('Precios de SAP: no se pudieron actualizar');
    expect(updateLineItems).not.toHaveBeenCalled();
  });
});

describe('the option off: everything stays as it is today', () => {
  const OFF = [
    ['no stockNotices block', configWith(null)],
    ['an empty stockNotices block', configWith({})],
    ['both switches false', configWith({ noStock: { enabled: false }, unavailable: { enabled: false } })],
    ['non-boolean switches', configWith({ noStock: { enabled: 'true' }, unavailable: { enabled: 1 } })],
  ];

  it.each(OFF)('INV-09 situation with %s: no stock note and no stockNotice in the audit', async (_name, config) => {
    const { useCase, notifier } = build({ config });

    const result = await useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
    expect(result.audit.rounds[0].selectedWarehouseStock).not.toHaveProperty('stockNotice');
  });

  it.each(OFF)('INV-10 situation with %s: no stock note, price written, audit as before', async (_name, config) => {
    const { useCase, notifier, updateLineItems } = build({ config, batchError: timeout() });

    const result = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
    expect(updateLineItems).toHaveBeenCalledTimes(1);
    expect(result.audit.rounds[0].selectedWarehouseStock).toEqual({
      warnings: [], error: { message: 'timeout of 30000ms exceeded' },
    });
  });

  it('never reads the history', async () => {
    const history = { readLast: jest.fn(async () => null) };
    const { useCase } = build({ config: configWith(null), history });

    await useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(history.readLast).not.toHaveBeenCalled();
  });
});

describe('the same notice is not written twice', () => {
  // A history that returns what the previous run left in its audit, like the real repository.
  const chain = () => {
    let last = null;
    return {
      remember: (result) => { last = noticeOf(result); },
      readLast: jest.fn(async () => last),
    };
  };

  it('skips the second identical event and keeps the chain going', async () => {
    const history = chain();
    const first = build({ history });
    const firstResult = await first.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);
    history.remember(firstResult);

    const second = build({ history });
    const secondResult = await second.useCase.execute(payload([line('1', 'MAT2'), line('2', 'MAT1')]), CONTEXT);
    history.remember(secondResult);

    expect(stockBodies(first.notifier)).toHaveLength(1);
    expect(stockBodies(second.notifier)).toHaveLength(0);
    expect(noticeOf(secondResult)).toEqual(expect.objectContaining({ noteWritten: true, skipped: 'unchanged' }));

    // A third identical event is still skipped: the skip carried noteWritten forward.
    const third = build({ history });
    await third.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);
    expect(stockBodies(third.notifier)).toHaveLength(0);
  });

  it('writes again when the set of products changed', async () => {
    const history = chain();
    const first = build({ history });
    history.remember(await first.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT));

    const second = build({ history });
    await second.useCase.execute(payload([line('1', 'MAT2'), line('2', 'MAT3')]), CONTEXT);

    expect(stockBodies(second.notifier)).toHaveLength(1);
    expect(stockBodies(second.notifier)[0]).toContain('<strong>MAT2</strong>, <strong>MAT3</strong>');
  });

  it('writes again when the previous note was never really written', async () => {
    const history = chain();
    const first = build({ history, notifier: jest.fn(async () => false) });
    const firstResult = await first.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);
    history.remember(firstResult);

    expect(noticeOf(firstResult).noteWritten).toBe(false);

    const second = build({ history });
    await second.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(stockBodies(second.notifier)).toHaveLength(1);
  });

  it('writes again when the notice went away and came back', async () => {
    const history = chain();
    const first = build({ history });
    history.remember(await first.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT));

    const recovered = build({ history });
    history.remember(await recovered.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT));

    const back = build({ history });
    await back.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(stockBodies(back.notifier)).toHaveLength(1);
  });

  it('treats an outage after a successful read as a new notice, even with the same products', async () => {
    const history = chain();
    const config = configWith({ unavailable: { enabled: true } });
    const outage = build({ history, config, batchError: timeout() });
    history.remember(await outage.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT));

    // SAP is back: the read succeeds and records that there is nothing to tell.
    const ok = build({ history, config });
    history.remember(await ok.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT));

    const outageAgain = build({ history, config, batchError: timeout() });
    await outageAgain.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(outage.notifier)).toHaveLength(1);
    expect(stockBodies(outageAgain.notifier)).toHaveLength(1);
  });

  it('skips a repeated outage note too', async () => {
    const history = chain();
    const first = build({ history, batchError: timeout() });
    history.remember(await first.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT));

    const second = build({ history, batchError: timeout() });
    await second.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(second.notifier)).toHaveLength(0);
  });

  it('fails open: if the history cannot be read, the note is written', async () => {
    const history = { readLast: jest.fn(async () => { throw new Error('mongo down'); }) };
    const { useCase, notifier, logger } = build({ history });

    await useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'mongo down' }));
  });
});

describe('a failed note never fails the price or the stock', () => {
  it('survives a notifier that throws', async () => {
    const notifier = jest.fn(async ({ body }) => {
      if (typeof body === 'string' && body.includes('Inventario:')) {
        throw new Error('hubspot down');
      }
      return true;
    });
    const { useCase, updateLineItems, logger } = build({ notifier });

    const result = await useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(updateLineItems).toHaveBeenCalledTimes(1);
    expect(updateLineItems.mock.calls[0][0].enrichedLineItems[0].warehouseStockProperties)
      .toEqual({ stock_total: 0, lotes_detalle: '' });
    expect(result.meta.dealUpdated).toBe(true);
    expect(noticeOf(result).noteWritten).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'hubspot down' }));
  });

  it('survives a notifier that reports it could not write (returns false)', async () => {
    const { useCase, updateLineItems } = build({ notifier: jest.fn(async () => false), batchError: timeout() });

    const result = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(updateLineItems).toHaveBeenCalledTimes(1);
    expect(noticeOf(result)).toEqual(expect.objectContaining({ kind: 'unavailable', noteWritten: false }));
  });
});
