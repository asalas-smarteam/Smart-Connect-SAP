import { jest } from '@jest/globals';
import SyncS4LineItemPricesByPriceList from '../../../src/application/use-cases/SyncS4LineItemPricesByPriceList.js';
import { buildLineItemPriceNoteBody } from '../../../src/domain/prices/lineItemPriceNote.service.js';
import { buildPriceOutageStockLine } from '../../../src/domain/warehouses/stock-notice.service.js';
import { NO_PRICE_REASON } from '../../../src/domain/prices/price-note-reasons.service.js';
import { createSapCallRecorder } from '../../../src/infrastructure/sap/sapCallRecorder.js';
import { normalizeSelectedWarehouseStockConfig } from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

const CANDIDATE = {
  conditionRecord: '1',
  conditionTable: '502',
  priceListType: 'ZC',
  conditionRateValue: 2,
  conditionCurrency: 'USD',
  conditionQuantity: 1,
  conditionQuantityUnit: 'EA',
  conditionIsDeleted: false,
};
// MAT1 has a price in SAP; every other material does not.
const PRICED = new Set(['MAT1']);

const AREA_ROW = {
  Customer: 'C1', SalesOrganization: 'P100', DistributionChannel: '01', Division: 'SC', PriceListType: 'ZC',
};

const TECHNICAL = /ENOTFOUND|ECONN|ETIMEDOUT|getaddrinfo|multidomsa|https?:|timeout of|condition record|ZPR0/i;

function build({
  sellerNotes = true,
  history = null,
  notifier = jest.fn(async () => true),
  salesAreaRows = [AREA_ROW],
  sapDownError = null,
  candidatesError = null,
  updateError = null,
  priced = PRICED,
  stockConfig = null,
} = {}) {
  const logger = { warn: jest.fn(), info: jest.fn() };
  const useCase = new SyncS4LineItemPricesByPriceList({
    credentialRepository: {
      resolveS4PriceListConfig: jest.fn(async () => ({
        conditionType: 'ZPR0',
        currencyProperty: 'cur',
        defaultPriceListType: 'ZA',
        defaultPriceListBySalesArea: {},
        ...(sellerNotes ? { sellerNotes: true } : {}),
      })),
      resolveHubspotCredentials: jest.fn(async () => ({})),
      resolveSapCredentials: jest.fn(async () => ({ serviceLayerBaseUrl: 'https://sap' })),
    },
    createPriceListClient: () => ({
      fetchCustomerSalesAreas: async (customer, filter = null) => {
        if (sapDownError) {
          throw sapDownError;
        }

        return salesAreaRows.filter((row) => row.Customer === customer
          && (!filter || (row.DistributionChannel === filter.distributionChannel)));
      },
      fetchConditionCandidates: async ({ material }) => {
        if (candidatesError) {
          throw candidatesError;
        }

        return priced.has(material)
          ? ['ZC', 'ZD'].map((priceListType) => ({ ...CANDIDATE, material, priceListType }))
          : [];
      },
    }),
    hubspotPriceClient: {
      getAccessToken: async () => 'token',
      updateLineItems: async () => {
        if (updateError) {
          throw updateError;
        }

        return { payload: {}, response: { results: [{ id: '1' }] } };
      },
      updateDealAmount: async () => ({ payload: {}, response: {} }),
    },
    buildErrorResponseSnapshot: (error) => ({ message: error.message }),
    buildWebhookSyncErrorEntry: (entry) => entry,
    buildLineItemPriceAudit: (trail) => trail,
    createSapCallRecorder,
    notifyLineItemPriceOutcome: notifier,
    dateProvider: () => new Date('2026-12-26T10:00:00.000Z'),
    logger,
    ...(stockConfig
      ? { selectedWarehouseConfigRepository: { getConfig: jest.fn(async () => stockConfig) } }
      : {}),
    ...(history ? { stockNoticeHistory: history } : {}),
  });

  return { useCase, notifier, logger };
}

// A history that behaves like the event collection: it keeps what each event recorded.
function memoryHistory() {
  const priceNotes = [];
  const stockNotices = [];

  return {
    priceNotes,
    stockNotices,
    readLastPriceNote: jest.fn(async () => priceNotes.at(-1) ?? null),
    readLast: jest.fn(async () => stockNotices.at(-1) ?? null),
    remember(audit) {
      const round = audit?.rounds?.[0];

      if (round?.priceNote) {
        priceNotes.push(round.priceNote);
      }

      if (round?.selectedWarehouseStock?.stockNotice) {
        stockNotices.push(round.selectedWarehouseStock.stockNotice);
      }
    },
  };
}

const CONTEXT = { tenantModels: {}, tenant: {}, tenantKey: 'tenant-a' };
const line = (id, itemCode) => ({ id, itemCode, quantity: 1, properties: {} });
const payload = (lineItems, extra = {}) => ({
  dealId: '77', customer: 'C1', salesOrganization: 'p100', distributionChannel: '01', lineItems, ...extra,
});
const THREE = [line('1', 'MAT1'), line('2', 'MAT2'), line('3', 'MAT3')];

async function run(useCase, lineItems = THREE, extra = {}) {
  return useCase.execute(payload(lineItems, extra), CONTEXT);
}

async function runFailing(useCase, lineItems = THREE, extra = {}) {
  try {
    await run(useCase, lineItems, extra);
  } catch (error) {
    return error;
  }

  throw new Error('expected the event to fail');
}

const bodies = (notifier) => notifier.mock.calls.map(([call]) => call.body);

describe('option OFF: the price notes are what they are today', () => {
  it('writes the original note on every event, with the English reason, and records nothing new', async () => {
    const history = memoryHistory();
    const { useCase, notifier } = build({ sellerNotes: false, history });
    const results = [await run(useCase), await run(useCase), await run(useCase)];

    expect(notifier).toHaveBeenCalledTimes(3);
    bodies(notifier).forEach((body) => {
      expect(body).toBe(buildLineItemPriceNoteBody({
        customer: 'C1',
        newCustomer: false,
        salesArea: { salesOrganization: 'P100', distributionChannel: '01', division: 'SC' },
        priceListType: 'ZC',
        reasonCode: null,
        customerSalesAreas: [],
        updatedCount: 1,
        skippedLineItems: [
          { itemCode: 'MAT2', reason: NO_PRICE_REASON },
          { itemCode: 'MAT3', reason: NO_PRICE_REASON },
        ],
      }));
      expect(body).toContain(NO_PRICE_REASON);
      expect(body.match(/<li>/g)).toHaveLength(2);
    });
    expect(history.readLastPriceNote).not.toHaveBeenCalled();
    results.forEach((result) => expect(result.audit.rounds[0].priceNote).toBeUndefined());
  });

  it('a technical failure keeps the raw error in the note, as today', async () => {
    const error = Object.assign(new Error('getaddrinfo ENOTFOUND sap.example.com'), { code: 'ENOTFOUND' });
    const { useCase, notifier } = build({ sellerNotes: false, sapDownError: error });

    await runFailing(useCase);

    expect(bodies(notifier)).toHaveLength(1);
    expect(bodies(notifier)[0]).toContain('Motivo: getaddrinfo ENOTFOUND sap.example.com');
  });

  it('keeps the same failure note twice in a row (no dedupe)', async () => {
    const { useCase, notifier } = build({
      sellerNotes: false,
      sapDownError: Object.assign(new Error('boom'), { code: 'ENOTFOUND' }),
    });

    await runFailing(useCase);
    await runFailing(useCase);

    expect(notifier).toHaveBeenCalledTimes(2);
  });
});

describe('option ON: the seller note', () => {
  it('says the reason in Spanish and groups the lines of the same reason in one row', async () => {
    const { useCase, notifier } = build();

    await run(useCase);

    const [body] = bodies(notifier);

    expect(body).toContain('Precios de SAP: actualización parcial');
    expect(body).toContain('<li><strong>MAT2</strong>, <strong>MAT3</strong>: SAP no tiene un precio vigente para estos productos</li>');
    expect(body.match(/<li>/g)).toHaveLength(1);
    expect(body).not.toMatch(TECHNICAL);
  });

  it('records what it wrote in the event audit, and the price result is unchanged', async () => {
    const { useCase } = build();
    const result = await run(useCase);

    expect(result.audit.rounds[0].priceNote).toEqual({
      kind: 'partial', signature: expect.any(String), noteWritten: true,
    });
    expect(result.meta).toMatchObject({ updatedCount: 1, skippedCount: 2 });
    expect(result.data.skippedLineItems.map((item) => item.reason)).toEqual([NO_PRICE_REASON, NO_PRICE_REASON]);
  });

  it('writes nothing and records an empty note when every line was priced', async () => {
    const { useCase, notifier } = build();
    const result = await run(useCase, [line('1', 'MAT1')]);

    expect(notifier).not.toHaveBeenCalled();
    expect(result.audit.rounds[0].priceNote).toEqual({ kind: null, signature: '', noteWritten: false });
  });
});

describe('option ON: the same note is not written twice', () => {
  it('skips an identical event (the three edits of one deal) and keeps the chain going', async () => {
    const history = memoryHistory();
    const { useCase, notifier } = build({ history });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      const result = await run(useCase);
      history.remember(result.audit);
    }

    expect(notifier).toHaveBeenCalledTimes(1);
    expect(history.priceNotes.map((note) => note.skipped ?? null)).toEqual([null, 'unchanged', 'unchanged']);
    expect(history.priceNotes[2]).toMatchObject({ noteWritten: true });
  });

  it('writes again when a line without price is added or changes', async () => {
    const history = memoryHistory();
    const { useCase, notifier } = build({ history });

    history.remember((await run(useCase)).audit);
    history.remember((await run(useCase, [...THREE, line('4', 'MAT4')])).audit);
    history.remember((await run(useCase, [line('1', 'MAT1'), line('2', 'MAT2')])).audit);

    expect(notifier).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['customer', { customer: 'C2' }],
    ['sales area', { distributionChannel: '02' }],
  ])('writes again when the %s changes', async (_name, change) => {
    const history = memoryHistory();
    const { useCase, notifier } = build({
      history,
      salesAreaRows: [
        AREA_ROW,
        { ...AREA_ROW, DistributionChannel: '02' },
        { ...AREA_ROW, Customer: 'C2' },
      ],
    });

    history.remember((await run(useCase)).audit);
    history.remember((await useCase.execute(payload(THREE, change), CONTEXT)).audit);

    expect(notifier).toHaveBeenCalledTimes(2);
  });

  it('writes again when the price list of the customer changes', async () => {
    const history = memoryHistory();
    const rows = [AREA_ROW];
    const { useCase, notifier } = build({ history, salesAreaRows: rows });

    history.remember((await run(useCase)).audit);
    rows[0] = { ...AREA_ROW, PriceListType: 'ZD' };
    history.remember((await run(useCase)).audit);

    expect(notifier).toHaveBeenCalledTimes(2);
  });

  it('writes again when the problem was solved and then comes back', async () => {
    const history = memoryHistory();
    const priced = new Set(['MAT1']);
    const { useCase, notifier } = build({ history, priced });

    history.remember((await run(useCase)).audit);
    priced.add('MAT2');
    priced.add('MAT3');
    history.remember((await run(useCase)).audit);
    priced.delete('MAT2');
    priced.delete('MAT3');
    history.remember((await run(useCase)).audit);

    expect(notifier).toHaveBeenCalledTimes(2);
    expect(bodies(notifier)[0]).toBe(bodies(notifier)[1]);
  });

  it('writes again when the previous note never really reached HubSpot', async () => {
    const history = memoryHistory();
    const notifier = jest.fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const { useCase } = build({ history, notifier });

    history.remember((await run(useCase)).audit);
    history.remember((await run(useCase)).audit);

    expect(notifier).toHaveBeenCalledTimes(2);
    expect(history.priceNotes.map((note) => note.noteWritten)).toEqual([false, true]);
  });

  it('fails open: a history that cannot be read means the note is written', async () => {
    const history = { readLastPriceNote: jest.fn(async () => { throw new Error('mongo down'); }) };
    const { useCase, notifier, logger } = build({ history });

    await run(useCase);

    expect(notifier).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({
      msg: expect.stringContaining('could not read the previous price note'),
    }));
  });

  it('is on its own: without a history repository the note is written every time', async () => {
    const { useCase, notifier } = build();

    await run(useCase);
    await run(useCase);

    expect(notifier).toHaveBeenCalledTimes(2);
  });

  it('a notifier that throws never fails the price', async () => {
    const notifier = jest.fn(async () => { throw new Error('hubspot'); });
    const { useCase } = build({ notifier });

    await expect(run(useCase)).resolves.toMatchObject({ meta: { updatedCount: 1 } });
  });
});

describe('option ON: technical failures', () => {
  const dnsError = () => Object.assign(
    new Error('getaddrinfo ENOTFOUND vhmldds4ci.hec.multidomsa.com'),
    { code: 'ENOTFOUND' }
  );

  it('SAP not reachable: no server, address or internal error in the note; full detail in the audit', async () => {
    const { useCase, notifier } = build({ sapDownError: dnsError() });
    const error = await runFailing(useCase);
    const [body] = bodies(notifier);

    expect(body).toContain('<p>Motivo: No se pudo conectar con SAP.</p>');
    expect(body).not.toMatch(TECHNICAL);
    expect(error.message).toBe('getaddrinfo ENOTFOUND vhmldds4ci.hec.multidomsa.com');
    expect(error.lineItemPriceAudit.fatalError.message).toBe('getaddrinfo ENOTFOUND vhmldds4ci.hec.multidomsa.com');
    expect(error.lineItemPriceAudit.calls.some((call) => call.ok === false && call.target === 'sap')).toBe(true);
    expect(error.lineItemPriceAudit.rounds[0].priceNote).toMatchObject({
      kind: 'failure', category: 'sapUnavailable', noteWritten: true,
    });
  });

  it('a retry of the same outage does not write the note again', async () => {
    const history = memoryHistory();
    const { useCase, notifier } = build({ history, sapDownError: dnsError() });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      const error = await runFailing(useCase);
      history.remember(error.lineItemPriceAudit);
    }

    expect(notifier).toHaveBeenCalledTimes(1);
  });

  it('the same outage with a different technical text is still the same note', async () => {
    const history = memoryHistory();
    const first = build({ history, sapDownError: dnsError() });

    history.remember((await runFailing(first.useCase)).lineItemPriceAudit);

    const second = build({
      history,
      sapDownError: Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' }),
    });

    await runFailing(second.useCase);

    expect(second.notifier).not.toHaveBeenCalled();
  });

  it('a SAP login refusal reads differently and is not an outage', async () => {
    const { useCase, notifier } = build({
      sapDownError: Object.assign(new Error('Request failed with status code 401'), { response: { status: 401 } }),
    });

    await runFailing(useCase);

    expect(bodies(notifier)[0]).toContain('Motivo: SAP no aceptó la conexión de la integración. Avisa a soporte.');
    expect(bodies(notifier)[0]).not.toMatch(TECHNICAL);
  });

  it('a HubSpot failure is told as such', async () => {
    const { useCase, notifier } = build({
      updateError: Object.assign(new Error('Request failed with status code 500'), { response: { status: 500 } }),
    });

    await runFailing(useCase);

    expect(bodies(notifier)[0]).toContain('Motivo: No se pudo guardar el resultado en HubSpot.');
  });

  it('a failure of the price read with an unknown error is told as a SAP problem, never with its message', async () => {
    const { useCase, notifier } = build({ candidatesError: new Error('TypeError: x is not a function') });
    const error = await runFailing(useCase);

    expect(error.message).toContain('TypeError');
    expect(bodies(notifier)[0]).toContain('Motivo: SAP no pudo responder la consulta de precios. Avisa a soporte.');
    expect(bodies(notifier)[0]).not.toContain('TypeError');
  });

  it('no line has a price: the failure note groups the lines too', async () => {
    const { useCase, notifier } = build({ priced: new Set() });

    await runFailing(useCase);

    const [body] = bodies(notifier);

    expect(body).toContain('Motivo: SAP no tiene un precio vigente para ninguna de las líneas.');
    expect(body).toContain('<strong>MAT1</strong>, <strong>MAT2</strong>, <strong>MAT3</strong>: SAP no tiene un precio vigente para estos productos');
    expect(body).not.toMatch(TECHNICAL);
  });

  it('the customer is not in the sales area: neutral text, once', async () => {
    const history = memoryHistory();
    const { useCase, notifier } = build({ history, salesAreaRows: [] });

    history.remember((await runFailing(useCase)).lineItemPriceAudit);
    history.remember((await runFailing(useCase)).lineItemPriceAudit);

    expect(notifier).toHaveBeenCalledTimes(1);
    expect(bodies(notifier)[0]).toContain('Corrige la organización de ventas del negocio, o pide que se registre');
  });

  it('missing sales area: neutral text', async () => {
    const { useCase, notifier } = build();

    await runFailing(useCase, THREE, { salesOrganization: '' });

    expect(bodies(notifier)[0]).toContain('Completa los dos campos y vuelve a guardar una línea');
  });
});

describe('option ON: the inventory paragraph of PR 169 stays', () => {
  const stockConfig = normalizeSelectedWarehouseStockConfig({
    isActive: true,
    allowedWarehousesByPlant: { P100: ['W01'] },
    autoStock: { isActive: true },
    stockNotices: { unavailable: { enabled: true } },
  });
  const down = () => Object.assign(new Error('getaddrinfo ENOTFOUND sap.example.com'), { code: 'ENOTFOUND' });

  it('one note: the seller version of the failure plus the inventory paragraph, once', async () => {
    const { useCase, notifier } = build({ stockConfig, sapDownError: down() });
    const error = await runFailing(useCase);
    const [body] = bodies(notifier);

    expect(notifier).toHaveBeenCalledTimes(1);
    expect(body).toContain('Motivo: No se pudo conectar con SAP.');
    expect(body.endsWith(buildPriceOutageStockLine())).toBe(true);
    expect(body).not.toContain('intentarlo de nuevo');
    expect(body).not.toMatch(TECHNICAL);
    expect(error.lineItemPriceAudit.rounds[0].selectedWarehouseStock.stockNotice).toMatchObject({
      kind: 'unavailable', source: 'priceFailure', noteWritten: true,
    });
    expect(error.lineItemPriceAudit.rounds[0].priceNote).toMatchObject({ kind: 'failure', noteWritten: true });
  });

  it('a retry of the outage is not written again (the 169 rule and the price rule agree)', async () => {
    const history = memoryHistory();
    const { useCase, notifier } = build({ history, stockConfig, sapDownError: down() });

    history.remember((await runFailing(useCase)).lineItemPriceAudit);
    const retry = await runFailing(useCase);

    expect(notifier).toHaveBeenCalledTimes(1);
    expect(retry.lineItemPriceAudit.rounds[0]?.priceNote).toBeUndefined();
  });

  it('without the inventory option, the outage note carries no inventory paragraph', async () => {
    const { useCase, notifier } = build({ sapDownError: down() });

    await runFailing(useCase);

    expect(bodies(notifier)[0]).not.toContain('inventario');
    expect(bodies(notifier)[0]).toContain('Vuelve a guardar una línea más tarde para intentarlo de nuevo.');
  });
});
