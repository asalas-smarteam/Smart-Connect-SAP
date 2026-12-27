import { buildLineItemPriceNoteBody } from '../../../src/domain/prices/lineItemPriceNote.service.js';
import { buildSellerPriceNote } from '../../../src/domain/prices/sellerPriceNote.service.js';
import {
  FAILURE_CATEGORIES,
  MISSING_ID_REASON,
  NO_PRICE_REASON,
  buildCurrencyMismatchReason,
  classifyPriceFailure,
  classifySkipReason,
  describePriceFailure,
  describeSkipReason,
} from '../../../src/domain/prices/price-note-reasons.service.js';

const AREA = { salesOrganization: 'TMDO', distributionChannel: '01', division: 'SC' };
const BASE = {
  customer: '100061', salesArea: AREA, priceListType: 'ZC', updatedCount: 1,
};
const skip = (itemCode, reason = NO_PRICE_REASON) => ({ itemCode, id: `id-${itemCode}`, reason });

// Words a seller in a voseo-free market would not write. Unicode lookarounds because \b does not
// treat accented letters as word characters.
const VOSEO = /(?<![\p{L}])(completá|volvé|corregí|pedí|avisá|guardá|revisá|intentá|tenés|podés|sos|vos)(?![\p{L}])/iu;
const TECHNICAL = /ENOTFOUND|ECONN|ETIMEDOUT|getaddrinfo|https?:|:\d{2,5}|\.com|\.net|\bZPR0\b|condition record|timeout of/i;

describe('price notes with the option OFF stay exactly as they were', () => {
  it('partial update keeps the English reason, one row per line', () => {
    expect(buildLineItemPriceNoteBody({
      ...BASE, skippedLineItems: [skip('30000593'), skip('30000594')],
    })).toBe(
      '<p><strong>Precios de SAP: actualización parcial</strong></p>'
      + '<p>Cliente SAP: 100061 &middot; Área de ventas: TMDO/01/SC &middot; Lista de precios: ZC</p>'
      + '<p>1 de 3 líneas se actualizaron con el precio de SAP.</p>'
      + '<p>Estas líneas quedaron sin precio:</p><ul>'
      + `<li><strong>30000593</strong>: ${NO_PRICE_REASON}</li>`
      + `<li><strong>30000594</strong>: ${NO_PRICE_REASON}</li></ul>`
    );
  });

  it('technical failure keeps the raw error, host included', () => {
    expect(buildLineItemPriceNoteBody({
      ...BASE, fatalErrorMessage: 'getaddrinfo ENOTFOUND sap.example.com',
    })).toBe(
      '<p><strong>Precios de SAP: no se pudieron actualizar</strong></p>'
      + '<p>Cliente SAP: 100061 &middot; Área de ventas: TMDO/01/SC &middot; Lista de precios: ZC</p>'
      + '<p>Motivo: getaddrinfo ENOTFOUND sap.example.com</p>'
      + '<p>Las líneas del negocio quedaron con el precio que ya tenían.</p>'
    );
  });

  it('missing sales area keeps its (voseo) text', () => {
    expect(buildLineItemPriceNoteBody({ customer: '100061', reasonCode: 'salesAreaMissing', fatalErrorMessage: 'x' })).toBe(
      '<p><strong>Precios de SAP: falta la organización de ventas</strong></p>'
      + '<p>Cliente SAP: 100061</p>'
      + '<p>Este negocio no tiene Organización o Canal de distribución. Completá los dos campos y'
      + ' volvé a guardar una línea para recalcular los precios.</p>'
      + '<p>Los precios de las líneas quedaron como estaban.</p>'
    );
  });
});

describe('reasons in plain Spanish', () => {
  it('"no price" reads as the seller example, singular and plural', () => {
    expect(describeSkipReason(classifySkipReason(NO_PRICE_REASON)))
      .toBe('SAP no tiene un precio vigente para este producto');
    expect(describeSkipReason(classifySkipReason(NO_PRICE_REASON), { plural: true }))
      .toBe('SAP no tiene un precio vigente para estos productos');
  });

  it('recognizes the reasons the price use case produces (round trip with their builders)', () => {
    expect(classifySkipReason(MISSING_ID_REASON).key).toBe('missingId');
    expect(classifySkipReason(buildCurrencyMismatchReason('USD', 'DOP'))).toEqual({
      key: 'currencyMismatch', currency: 'USD', dealCurrency: 'DOP',
    });
    expect(describeSkipReason(classifySkipReason(buildCurrencyMismatchReason('USD', 'DOP'))))
      .toBe('El precio de SAP está en USD y el negocio está en DOP');
    expect(classifySkipReason(undefined).key).toBe('noPrice');
    expect(classifySkipReason('something new').key).toBe('unknown');
  });

  it('never leaks an unknown English reason', () => {
    expect(describeSkipReason(classifySkipReason('something new'))).toBe('No se pudo calcular el precio de esta línea');
  });

  it('classifies failures by where they happened, not by their message', () => {
    const net = Object.assign(new Error('getaddrinfo ENOTFOUND host'), { code: 'ENOTFOUND' });
    const auth = Object.assign(new Error('x'), { response: { status: 401 } });
    const odata = Object.assign(new Error('x'), { response: { status: 400 } });
    const down = Object.assign(new Error('x'), { response: { status: 503 } });

    expect(classifyPriceFailure({ error: net, failedCallTarget: 'sap' })).toBe(FAILURE_CATEGORIES.sapUnavailable);
    expect(classifyPriceFailure({ error: down, failedCallTarget: 'sap' })).toBe(FAILURE_CATEGORIES.sapUnavailable);
    expect(classifyPriceFailure({ error: auth, failedCallTarget: 'sap' })).toBe(FAILURE_CATEGORIES.sapAuth);
    expect(classifyPriceFailure({ error: odata, failedCallTarget: 'sap' })).toBe(FAILURE_CATEGORIES.sapRejected);
    expect(classifyPriceFailure({ error: net, failedCallTarget: 'hubspot' })).toBe(FAILURE_CATEGORIES.hubspotFailed);
    expect(classifyPriceFailure({ error: new Error('boom') })).toBe(FAILURE_CATEGORIES.generic);
    expect(classifyPriceFailure({ error: Object.assign(new Error('x'), { noteReason: 'configMissing' }) }))
      .toBe(FAILURE_CATEGORIES.configMissing);
    expect(classifyPriceFailure({ error: Object.assign(new Error('x'), { noteReason: 'manualPriceRead' }) }))
      .toBe(FAILURE_CATEGORIES.hubspotFailed);
    expect(classifyPriceFailure({ error: Object.assign(new Error('x'), { noteReason: 'toString' }) }))
      .toBe(FAILURE_CATEGORIES.generic);
  });
});

describe('the seller note', () => {
  it('returns null when there is nothing to tell', () => {
    expect(buildSellerPriceNote({ ...BASE })).toBeNull();
  });

  it('groups the lines that share a reason in ONE row with their codes', () => {
    const { body } = buildSellerPriceNote({
      ...BASE,
      skippedLineItems: [skip('30000593'), skip('30000594'), skip('30000593'), { id: '9', itemCode: null, reason: NO_PRICE_REASON }],
    });

    expect(body).toContain('<p><strong>Precios de SAP: actualización parcial</strong></p>');
    expect(body).toContain('<p>1 de 5 líneas se actualizaron con el precio de SAP.</p>');
    expect(body.match(/<li>/g)).toHaveLength(1);
    expect(body).toContain(
      '<li><strong>30000593</strong>, <strong>30000594</strong>, 1 línea sin código de producto:'
      + ' SAP no tiene un precio vigente para estos productos</li>'
    );
  });

  it('keeps different reasons in different rows, in order of appearance', () => {
    const { body } = buildSellerPriceNote({
      ...BASE,
      skippedLineItems: [
        skip('A1'),
        skip('B1', buildCurrencyMismatchReason('USD', 'DOP')),
        skip('C1'),
        skip('D1', buildCurrencyMismatchReason('EUR', 'DOP')),
      ],
    });

    expect(body).toContain(
      '<li><strong>A1</strong>, <strong>C1</strong>: SAP no tiene un precio vigente para estos productos</li>'
      + '<li><strong>B1</strong>: El precio de SAP está en USD y el negocio está en DOP</li>'
      + '<li><strong>D1</strong>: El precio de SAP está en EUR y el negocio está en DOP</li>'
    );
  });

  it('a single product reads in the singular', () => {
    const { body } = buildSellerPriceNote({ ...BASE, skippedLineItems: [skip('30000593')] });

    expect(body).toContain('<li><strong>30000593</strong>: SAP no tiene un precio vigente para este producto</li>');
  });

  it('caps a very long row', () => {
    const codes = Array.from({ length: 25 }, (_, index) => skip(`P${index}`));
    const { body } = buildSellerPriceNote({ ...BASE, skippedLineItems: codes });

    expect(body).toContain('5 más: SAP no tiene');
    expect(body.match(/<strong>/g)).toHaveLength(1 + 20);
  });

  it.each([
    ['SAP is unreachable', FAILURE_CATEGORIES.sapUnavailable, 'No se pudo conectar con SAP.'],
    ['SAP refuses the login', FAILURE_CATEGORIES.sapAuth, 'SAP no aceptó la conexión de la integración. Avisa a soporte.'],
    ['HubSpot fails', FAILURE_CATEGORIES.hubspotFailed, 'No se pudo guardar el resultado en HubSpot.'],
    ['unknown', FAILURE_CATEGORIES.generic, 'Ocurrió un problema al calcular los precios. Avisa a soporte.'],
  ])('technical failure, %s: plain reason, no technical detail', (_name, failureCategory, reason) => {
    const { body } = buildSellerPriceNote({
      ...BASE,
      failureCategory,
      fatalErrorMessage: 'getaddrinfo ENOTFOUND vhmldds4ci.hec.multidomsa.com',
    });

    expect(body).toContain(`<p>Motivo: ${reason}</p>`);
    expect(body).not.toMatch(TECHNICAL);
    expect(body).toContain('<p>Las líneas del negocio quedaron con el precio que ya tenían.</p>');
  });

  it('asks to save again later only for failures that fix themselves', () => {
    const retry = 'Vuelve a guardar una línea más tarde para intentarlo de nuevo.';
    const fatalErrorMessage = 'x';

    expect(buildSellerPriceNote({ ...BASE, fatalErrorMessage, failureCategory: 'sapUnavailable' }).body).toContain(retry);
    expect(buildSellerPriceNote({ ...BASE, fatalErrorMessage, failureCategory: 'sapAuth' }).body).not.toContain(retry);
  });

  it('keeps the inventory paragraph of the outage and does not say it twice', () => {
    const stockUnavailableLine = '<p>SAP no respondió en este momento, por eso tampoco se pudo consultar el inventario.</p>';
    const { body } = buildSellerPriceNote({
      ...BASE, fatalErrorMessage: 'x', failureCategory: 'sapUnavailable', stockUnavailableLine,
    });

    expect(body.endsWith(stockUnavailableLine)).toBe(true);
    expect(body).not.toContain('intentarlo de nuevo');
  });

  it('writes the sales-area notes without voseo', () => {
    const missing = buildSellerPriceNote({ customer: '100061', reasonCode: 'salesAreaMissing', fatalErrorMessage: 'x' }).body;
    const notFound = buildSellerPriceNote({
      ...BASE,
      reasonCode: 'salesAreaNotFound',
      fatalErrorMessage: 'x',
      customerSalesAreas: [{ salesOrganization: 'CPDO', distributionChannel: '01', priceListType: 'ZD' }],
    }).body;

    expect(missing).toContain('Completa los dos campos y vuelve a guardar una línea');
    expect(notFound).toContain('Corrige la organización de ventas del negocio, o pide que se registre el cliente');
    expect(missing).not.toMatch(VOSEO);
    expect(notFound).not.toMatch(VOSEO);
  });

  it('no seller text carries voseo, the English reasons or internal codes', () => {
    const bodies = [
      buildSellerPriceNote({
        ...BASE,
        skippedLineItems: [skip('A'), skip('B', buildCurrencyMismatchReason('USD', 'DOP')), skip('C', MISSING_ID_REASON)],
      }).body,
      ...Object.values(FAILURE_CATEGORIES).map(
        (category) => `<p>${describePriceFailure(category)}</p>`
      ),
    ];

    bodies.forEach((body) => {
      expect(body).not.toMatch(VOSEO);
      expect(body).not.toMatch(TECHNICAL);
    });
  });

  describe('signature', () => {
    const base = { ...BASE, skippedLineItems: [skip('A'), skip('B')] };
    const sign = (input) => buildSellerPriceNote(input).signature;

    it('is the same for the same facts, whatever the order of the lines', () => {
      expect(sign({ ...base, skippedLineItems: [skip('B'), skip('A')] })).toBe(sign(base));
    });

    it.each([
      ['another line without price', { skippedLineItems: [skip('A'), skip('B'), skip('C')] }],
      ['another reason', { skippedLineItems: [skip('A'), skip('B', MISSING_ID_REASON)] }],
      ['another customer', { customer: '999' }],
      ['another sales area', { salesArea: { ...AREA, distributionChannel: '02' } }],
      ['another price list', { priceListType: 'ZD' }],
      ['another number of updated lines', { updatedCount: 2 }],
    ])('changes with %s', (_name, change) => {
      expect(sign({ ...base, ...change })).not.toBe(sign(base));
    });

    it('does not depend on the technical error text', () => {
      const failure = { ...BASE, failureCategory: 'sapUnavailable' };

      expect(sign({ ...failure, fatalErrorMessage: 'getaddrinfo ENOTFOUND a' }))
        .toBe(sign({ ...failure, fatalErrorMessage: 'timeout of 30000ms exceeded' }));
    });

    it('changes with the category of the failure and with the inventory paragraph', () => {
      const failure = { ...BASE, fatalErrorMessage: 'x' };

      expect(sign({ ...failure, failureCategory: 'sapUnavailable' })).not.toBe(sign({ ...failure, failureCategory: 'sapAuth' }));
      expect(sign({ ...failure, failureCategory: 'sapUnavailable' }))
        .not.toBe(sign({ ...failure, failureCategory: 'sapUnavailable', stockUnavailableLine: '<p>x</p>' }));
    });
  });
});
