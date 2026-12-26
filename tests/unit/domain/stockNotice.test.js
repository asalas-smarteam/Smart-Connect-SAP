import {
  STOCK_NOTICE_KINDS,
  buildPriceOutageSignature,
  buildPriceOutageStockLine,
  buildStockNoticeBody,
  buildStockNoticeSignature,
  isSapUnavailableError,
  normalizeStockNoticesConfig,
} from '../../../src/domain/warehouses/stock-notice.service.js';
import { normalizeSelectedWarehouseStockConfig } from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

describe('normalizeStockNoticesConfig', () => {
  it('is off by default and for anything but the literal boolean true', () => {
    expect(normalizeStockNoticesConfig(undefined)).toBeNull();
    expect(normalizeStockNoticesConfig(null)).toBeNull();
    expect(normalizeStockNoticesConfig([])).toBeNull();
    expect(normalizeStockNoticesConfig({})).toBeNull();
    expect(normalizeStockNoticesConfig({ noStock: { enabled: 'true' }, unavailable: { enabled: 1 } })).toBeNull();
    expect(normalizeStockNoticesConfig({ noStock: true })).toBeNull();
  });

  it('turns each notice on independently', () => {
    expect(normalizeStockNoticesConfig({ noStock: { enabled: true } })).toEqual({ noStock: true, unavailable: false });
    expect(normalizeStockNoticesConfig({ unavailable: { enabled: true } })).toEqual({ noStock: false, unavailable: true });
    expect(normalizeStockNoticesConfig({ noStock: { enabled: true }, unavailable: { enabled: true } }))
      .toEqual({ noStock: true, unavailable: true });
  });
});

describe('stockNotices inside the s4SelectedWarehouseStock config', () => {
  const base = { isActive: true, autoStock: { isActive: true } };

  it('is absent from the normalized config unless it is on, so the shape of every other tenant is unchanged', () => {
    expect(normalizeSelectedWarehouseStockConfig(base)).not.toHaveProperty('stockNotices');
    expect(normalizeSelectedWarehouseStockConfig({ ...base, stockNotices: {} })).not.toHaveProperty('stockNotices');
  });

  it('is carried when on and autoStock is active', () => {
    const config = normalizeSelectedWarehouseStockConfig({
      ...base, stockNotices: { noStock: { enabled: true } },
    });

    expect(config.stockNotices).toEqual({ noStock: true, unavailable: false });
  });

  it('is ignored without autoStock', () => {
    const config = normalizeSelectedWarehouseStockConfig({
      isActive: true,
      selectedWarehouseProperty: 'selected',
      stockProperty: 'stock',
      stockNotices: { noStock: { enabled: true }, unavailable: { enabled: true } },
    });

    expect(config).not.toHaveProperty('stockNotices');
  });
});

describe('isSapUnavailableError', () => {
  it('is true for timeouts, connection failures and 5xx replies', () => {
    expect(isSapUnavailableError({ code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' })).toBe(true);
    expect(isSapUnavailableError({ code: 'ETIMEDOUT' })).toBe(true);
    expect(isSapUnavailableError({ code: 'ECONNRESET' })).toBe(true);
    expect(isSapUnavailableError({ code: 'ECONNREFUSED' })).toBe(true);
    expect(isSapUnavailableError({ code: 'ENOTFOUND' })).toBe(true);
    expect(isSapUnavailableError({ request: {}, message: 'socket hang up' })).toBe(true);
    expect(isSapUnavailableError(new Error('Request timed out'))).toBe(true);
    expect(isSapUnavailableError({ response: { status: 500 } })).toBe(true);
    expect(isSapUnavailableError({ response: { status: 503 } })).toBe(true);
  });

  it('is false when SAP answered with a 4xx or when it is not an HTTP failure at all', () => {
    expect(isSapUnavailableError({ response: { status: 400 } })).toBe(false);
    expect(isSapUnavailableError({ response: { status: 401 } })).toBe(false);
    expect(isSapUnavailableError({ response: { status: 404 } })).toBe(false);
    expect(isSapUnavailableError(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(false);
    expect(isSapUnavailableError(new Error('boom'))).toBe(false);
    expect(isSapUnavailableError(null)).toBe(false);
  });

  it('trusts the status over the code when SAP did reply', () => {
    expect(isSapUnavailableError({ code: 'ECONNABORTED', response: { status: 400 } })).toBe(false);
  });
});

describe('buildStockNoticeSignature', () => {
  it('does not depend on the order or the repetition of the products', () => {
    const a = buildStockNoticeSignature({ kind: 'noStock', plant: 'p100', products: ['B', 'A', 'A'] });
    const b = buildStockNoticeSignature({ kind: 'noStock', plant: 'P100', products: ['A', 'B'] });

    expect(a).toBe(b);
  });

  it('changes with the kind, the plant and the products', () => {
    const base = { kind: 'noStock', plant: 'P100', products: ['A'] };
    const signature = buildStockNoticeSignature(base);

    expect(buildStockNoticeSignature({ ...base, kind: 'unavailable' })).not.toBe(signature);
    expect(buildStockNoticeSignature({ ...base, plant: 'P200' })).not.toBe(signature);
    expect(buildStockNoticeSignature({ ...base, products: ['A', 'B'] })).not.toBe(signature);
  });
});

describe('buildStockNoticeBody', () => {
  it('INV-09: says in plain words that there is no stock, with the product and the company', () => {
    expect(buildStockNoticeBody({ kind: STOCK_NOTICE_KINDS.noStock, plant: 'tmdo', products: ['30000585'] }))
      .toBe(
        '<p><strong>Inventario: sin stock disponible</strong></p>'
        + '<p>El producto <strong>30000585</strong> no tiene stock disponible en los almacenes permitidos de la sociedad TMDO.</p>'
        + '<p>El stock total de esa línea quedó en 0.</p>'
      );
  });

  it('INV-09: uses the plural and lists every product once, sorted', () => {
    expect(buildStockNoticeBody({ kind: STOCK_NOTICE_KINDS.noStock, plant: 'TMDO', products: ['B2', 'A1', 'B2'] }))
      .toBe(
        '<p><strong>Inventario: sin stock disponible</strong></p>'
        + '<p>Los productos <strong>A1</strong>, <strong>B2</strong> no tienen stock disponible en los almacenes permitidos de la sociedad TMDO.</p>'
        + '<p>El stock total de esas líneas quedó en 0.</p>'
      );
  });

  it('INV-10: says the inventory could not be checked and that the shown stock may be out of date', () => {
    expect(buildStockNoticeBody({ kind: STOCK_NOTICE_KINDS.unavailable, plant: 'TMDO', products: ['30000585'] }))
      .toBe(
        '<p><strong>Inventario: no disponible por el momento</strong></p>'
        + '<p>No se pudo consultar el inventario de la sociedad TMDO en este momento.'
        + ' El stock que se muestra en la línea de <strong>30000585</strong> puede no estar al día.</p>'
        + '<p>Puedes seguir cotizando. Vuelve a guardar una línea más tarde para actualizar el stock.</p>'
      );
  });

  it('total outage paragraph: SAP did not answer, no inventory check, stock may be out of date', () => {
    expect(buildPriceOutageStockLine()).toBe(
      '<p>SAP no respondió en este momento, por eso tampoco se pudo consultar el inventario.'
      + ' El stock que se muestra en las líneas puede no estar al día.'
      + ' Vuelve a guardar una línea más tarde para actualizar precios y stock.</p>'
    );
  });

  // Sellers in the Dominican Republic and Guatemala read these: neutral Spanish, no voseo.
  it('has no voseo in any of the new texts', () => {
    const texts = [
      buildStockNoticeBody({ kind: 'noStock', plant: 'TMDO', products: ['A'] }),
      buildStockNoticeBody({ kind: 'noStock', plant: 'TMDO', products: ['A', 'B'] }),
      buildStockNoticeBody({ kind: 'unavailable', plant: 'TMDO', products: ['A'] }),
      buildStockNoticeBody({ kind: 'unavailable', plant: 'TMDO', products: ['A', 'B'] }),
      buildPriceOutageStockLine(),
    ].map((text) => text.replace(/<[^>]+>/g, ' '));
    // "vos" and the usual voseo verb forms (podés, tenés, volvé, guardá, seguí...). An explicit list on
    // purpose: a generic "-és/-ás" pattern would flag "más" and "después".
    const voseo = new RegExp(
      '(?<![\\p{L}])(vos|pod[eé]s|ten[eé]s|quer[eé]s|sab[eé]s|volv[eé]|guard[aá]|segu[ií]|complet[aá]'
      + '|revis[aá]|dej[aá]|prob[aá]|intent[aá]|esper[aá]|corr[eé]g[ií]|mir[aá]|escrib[ií]|ven[ií])(?![\\p{L}])',
      'iu'
    );

    // The check itself has to catch the old wording, or it protects nothing.
    expect('Podés seguir cotizando. Volvé a guardar').toMatch(voseo);
    expect('Puedes seguir cotizando. Vuelve a guardar una línea más tarde').not.toMatch(voseo);

    for (const text of texts) {
      expect(text).not.toMatch(voseo);
    }
  });

  it('the outage signature does not depend on case and is not the signature of a product notice', () => {
    expect(buildPriceOutageSignature('p100')).toBe(buildPriceOutageSignature('P100'));
    expect(buildPriceOutageSignature('P100')).toBe('unavailable|P100|');
    expect(buildPriceOutageSignature('P100'))
      .not.toBe(buildStockNoticeSignature({ kind: 'unavailable', plant: 'P100', products: ['A'] }));
  });

  it('keeps the two cases apart: different headlines, and no technical text in either', () => {
    const noStock = buildStockNoticeBody({ kind: 'noStock', plant: 'TMDO', products: ['A'] });
    const unavailable = buildStockNoticeBody({ kind: 'unavailable', plant: 'TMDO', products: ['A'] });

    expect(noStock).not.toBe(unavailable);

    for (const body of [noStock, unavailable]) {
      expect(body).not.toMatch(/SAP|timeout|5\d\d|OData|error/i);
    }
  });

  it('caps a long product list', () => {
    const products = Array.from({ length: 20 }, (_, index) => `P${String(index).padStart(2, '0')}`);
    const body = buildStockNoticeBody({ kind: 'unavailable', plant: 'TMDO', products });

    expect(body).toContain('<strong>P14</strong> y 5 más');
    expect(body).not.toContain('P15');
  });

  it('escapes the product codes', () => {
    expect(buildStockNoticeBody({ kind: 'noStock', plant: 'TMDO', products: ['<b>X</b>'] }))
      .toContain('&lt;b&gt;X&lt;/b&gt;');
  });

  it('returns null with no products, no plant or an unknown kind', () => {
    expect(buildStockNoticeBody({ kind: 'noStock', plant: 'TMDO', products: [] })).toBeNull();
    expect(buildStockNoticeBody({ kind: 'noStock', plant: '', products: ['A'] })).toBeNull();
    expect(buildStockNoticeBody({ kind: null, plant: 'TMDO', products: ['A'] })).toBeNull();
  });
});
