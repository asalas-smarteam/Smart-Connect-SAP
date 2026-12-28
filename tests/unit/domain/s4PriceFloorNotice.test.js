import {
  buildPriceFloorNoticeBody,
  describeViolationForAudit,
  findPriceFloorViolations,
  normalizeMaxDiscountPercent,
  resolveMaxDiscountPercent,
} from '../../../src/domain/prices/s4-price-floor-notice.service.js';

const item = (material, rate, extra = {}) => ({
  Material: material,
  to_PricingElement: rate === null
    ? undefined
    : [{ ConditionType: 'ZPR0', ConditionRateValue: String(rate), ConditionCurrency: 'USD', ...extra }],
});
const listPrice = (price, overrides = {}) => ({
  price, currency: 'USD', conditionQuantity: 1, ...overrides,
});

function violationsFor({ items, listPrices, percent = 10, lineItems = [], headerCurrency = 'USD' }) {
  return findPriceFloorViolations({
    items, lineItems, listPrices, maxDiscountPercent: percent, headerCurrency,
  });
}

describe('normalizeMaxDiscountPercent', () => {
  it.each([0, 5, 12.5, 100])('accepts %p', (value) => {
    expect(normalizeMaxDiscountPercent(value)).toBe(value);
  });

  it.each([-1, 100.01, NaN, Infinity, '10', null, undefined, {}, true])('rejects %p', (value) => {
    expect(normalizeMaxDiscountPercent(value)).toBeNull();
  });
});

describe('resolveMaxDiscountPercent', () => {
  const settings = { maxDiscountPercent: 10, maxDiscountPercentBySalesOrganization: { ORG1: 25, ORG2: 0 } };

  it('uses the organization entry over the general percentage', () => {
    expect(resolveMaxDiscountPercent({ settings, salesOrganization: 'ORG1' })).toBe(25);
  });

  it('matches the organization ignoring case and spaces around it', () => {
    expect(resolveMaxDiscountPercent({ settings, salesOrganization: ' org1 ' })).toBe(25);
  });

  it('keeps an organization percentage of 0 (it is not "missing")', () => {
    expect(resolveMaxDiscountPercent({ settings, salesOrganization: 'ORG2' })).toBe(0);
  });

  it('falls back to the general percentage when the organization has no entry', () => {
    expect(resolveMaxDiscountPercent({ settings, salesOrganization: 'ORG9' })).toBe(10);
    expect(resolveMaxDiscountPercent({ settings, salesOrganization: null })).toBe(10);
  });

  it('is null when neither is configured', () => {
    expect(resolveMaxDiscountPercent({ settings: { maxDiscountPercentBySalesOrganization: {} }, salesOrganization: 'ORG1' }))
      .toBeNull();
    expect(resolveMaxDiscountPercent({ settings: undefined, salesOrganization: 'ORG1' })).toBeNull();
  });

  it('treats an invalid general percentage as not configured', () => {
    expect(resolveMaxDiscountPercent({ settings: { maxDiscountPercent: 150 }, salesOrganization: 'ORG1' })).toBeNull();
  });
});

describe('findPriceFloorViolations', () => {
  it('flags a price below list minus the maximum discount', () => {
    const result = violationsFor({
      items: [item('A', 89)],
      listPrices: { A: listPrice(100) },
      lineItems: [{ name: 'Product A' }],
    });

    expect(result).toEqual([{
      product: 'Product A',
      material: 'A',
      currency: 'USD',
      priceScaled: 890000,
      minimumScaled: 900000,
      differenceScaled: 10000,
    }]);
  });

  it('does not flag a price exactly at the minimum, nor above it', () => {
    expect(violationsFor({ items: [item('A', 90)], listPrices: { A: listPrice(100) } })).toEqual([]);
    expect(violationsFor({ items: [item('A', 120)], listPrices: { A: listPrice(100) } })).toEqual([]);
  });

  it('is not fooled by float noise at the boundary', () => {
    // 100 * (1 - 0.07) is 93.00000000000001 in floating point.
    expect(violationsFor({ items: [item('A', 93)], listPrices: { A: listPrice(100) }, percent: 7 })).toEqual([]);
    expect(violationsFor({ items: [item('A', 92.99)], listPrices: { A: listPrice(100) }, percent: 7 })).toHaveLength(1);
  });

  it('with a percentage of 0 flags anything below the list price', () => {
    expect(violationsFor({ items: [item('A', 100)], listPrices: { A: listPrice(100) }, percent: 0 })).toEqual([]);
    expect(violationsFor({ items: [item('A', 99.99)], listPrices: { A: listPrice(100) }, percent: 0 })).toHaveLength(1);
  });

  it('with a percentage of 100 never flags a non-negative price', () => {
    expect(violationsFor({ items: [item('A', 0)], listPrices: { A: listPrice(100) }, percent: 100 })).toEqual([]);
  });

  it('collects every offending line, in order, and leaves the fine ones out', () => {
    const result = violationsFor({
      items: [item('A', 50), item('B', 200), item('C', 10)],
      listPrices: { A: listPrice(100), B: listPrice(100), C: listPrice(20) },
      lineItems: [{ name: 'A name' }, { name: 'B name' }, {}],
    });

    expect(result.map((entry) => entry.product)).toEqual(['A name', 'C']);
  });

  it('skips a line without a list price', () => {
    expect(violationsFor({ items: [item('A', 1)], listPrices: {} })).toEqual([]);
    expect(violationsFor({ items: [item('A', 1)], listPrices: undefined })).toEqual([]);
  });

  it('skips a line whose list price is not positive', () => {
    expect(violationsFor({ items: [item('A', 1)], listPrices: { A: listPrice(0) } })).toEqual([]);
  });

  it('skips a line that was sent without a price (SAP priced it)', () => {
    expect(violationsFor({ items: [item('A', null)], listPrices: { A: listPrice(100) } })).toEqual([]);
  });

  it('skips a line whose rate is empty instead of reading it as 0', () => {
    const empty = { Material: 'A', to_PricingElement: [{ ConditionRateValue: '', ConditionCurrency: 'USD' }] };

    expect(violationsFor({ items: [empty], listPrices: { A: listPrice(100) } })).toEqual([]);
  });

  it('does not compare when the list price currency differs from the line currency (no conversion)', () => {
    expect(violationsFor({
      items: [item('A', 1)],
      listPrices: { A: listPrice(100, { currency: 'DOP' }) },
    })).toEqual([]);
  });

  it('compares currencies ignoring case', () => {
    expect(violationsFor({
      items: [item('A', 1)],
      listPrices: { A: listPrice(100, { currency: 'usd' }) },
    })).toHaveLength(1);
  });

  it('uses the header currency when the item does not carry one, and skips when none is known', () => {
    const noCurrency = { Material: 'A', to_PricingElement: [{ ConditionRateValue: '1' }] };

    expect(violationsFor({ items: [noCurrency], listPrices: { A: listPrice(100) } })).toHaveLength(1);
    expect(violationsFor({ items: [noCurrency], listPrices: { A: listPrice(100) }, headerCurrency: null })).toEqual([]);
  });

  describe('price unit', () => {
    it('with ConditionQuantity 1 sent (priceUnit on) the rate is already the unit price', () => {
      // List: 2700 per 1000 KG -> 2.70 per KG. Sent 2.00 per 1 KG.
      const result = violationsFor({
        items: [item('A', 2, { ConditionQuantity: '1', ConditionQuantityUnit: 'KG' })],
        listPrices: { A: listPrice(2.7, { conditionQuantity: 1000 }) },
      });

      expect(result).toHaveLength(1);
      expect(result[0].priceScaled).toBe(20000);
      expect(result[0].minimumScaled).toBe(24300);
    });

    it('without a sent quantity SAP prices per the record pricing unit, so the rate is divided by it', () => {
      // Sent 2700 with no quantity: SAP reads it per 1000 KG -> 2.70 per KG, equal to the list.
      expect(violationsFor({
        items: [item('A', 2700)],
        listPrices: { A: listPrice(2.7, { conditionQuantity: 1000 }) },
      })).toEqual([]);

      // Sent 2000 per 1000 KG -> 2.00 per KG, below the 2.43 minimum.
      expect(violationsFor({
        items: [item('A', 2000)],
        listPrices: { A: listPrice(2.7, { conditionQuantity: 1000 }) },
      })).toHaveLength(1);
    });

    it('skips the line when no quantity is known on either side', () => {
      expect(violationsFor({
        items: [item('A', 1)],
        listPrices: { A: listPrice(100, { conditionQuantity: null }) },
      })).toEqual([]);
    });
  });
});

describe('buildPriceFloorNoticeBody', () => {
  const violation = (overrides = {}) => ({
    product: 'Cable 12AWG',
    material: 'A01',
    currency: 'USD',
    priceScaled: 850000,
    minimumScaled: 900000,
    differenceScaled: 50000,
    ...overrides,
  });

  it('writes the exact note for one line', () => {
    expect(buildPriceFloorNoticeBody({
      quotationNumber: 'TD10007321',
      violations: [violation()],
      maxDiscountPercent: 10,
    })).toBe(
      '<p><strong>Aviso de precio mínimo:</strong> hay un producto de esta cotización con un precio por debajo '
      + 'del mínimo permitido. La cotización sí se creó en SAP (número TD10007321).</p>'
      + '<p>El mínimo es el precio de lista menos el 10% de descuento máximo. Los precios son por unidad.</p>'
      + '<p>Producto: Cable 12AWG | Precio: USD 85.00 | Mínimo: USD 90.00 | Diferencia: USD 5.00</p>'
      + '<p>Revisa estos precios antes de enviar la cotización al cliente.</p>'
    );
  });

  it('lists several lines in ONE note, with plural wording and thousands separators', () => {
    const body = buildPriceFloorNoticeBody({
      quotationNumber: null,
      violations: [
        violation(),
        violation({
          product: 'Pump <X>', priceScaled: 12345600, minimumScaled: 13500000, differenceScaled: 1154400,
        }),
      ],
      maxDiscountPercent: 12.5,
    });

    expect(body).toContain('hay productos de esta cotización');
    expect(body).toContain('La cotización sí se creó en SAP.</p>');
    expect(body).toContain('menos el 12.5% de descuento máximo');
    expect(body).toContain('Producto: Cable 12AWG | Precio: USD 85.00');
    expect(body).toContain('Producto: Pump &lt;X&gt; | Precio: USD 1,234.56 | Mínimo: USD 1,350.00 | Diferencia: USD 115.44');
    expect(body.match(/Aviso de precio mínimo/g)).toHaveLength(1);
  });

  it('shows up to four decimals when the price really has them', () => {
    const body = buildPriceFloorNoticeBody({
      quotationNumber: 'X1',
      violations: [violation({ priceScaled: 20000, minimumScaled: 24300, differenceScaled: 4300 })],
      maxDiscountPercent: 10,
    });

    expect(body).toContain('Precio: USD 2.00 | Mínimo: USD 2.43 | Diferencia: USD 0.43');
    expect(buildPriceFloorNoticeBody({
      quotationNumber: 'X1',
      violations: [violation({ priceScaled: 12345, minimumScaled: 12350, differenceScaled: 5 })],
      maxDiscountPercent: 10,
    })).toContain('Precio: USD 1.2345 | Mínimo: USD 1.235 | Diferencia: USD 0.0005');
  });

  it('keeps internal codes out of the text', () => {
    const body = buildPriceFloorNoticeBody({ quotationNumber: 'X1', violations: [violation()], maxDiscountPercent: 10 });

    expect(body).not.toMatch(/A01|ZPR0|condition/i);
  });
});

describe('describeViolationForAudit', () => {
  it('uses plain decimals without thousands separators', () => {
    expect(describeViolationForAudit({
      material: 'A01', currency: 'USD', priceScaled: 12345600, minimumScaled: 13500000, differenceScaled: 1154400,
    })).toEqual({
      material: 'A01', currency: 'USD', price: '1234.56', minimum: '1350.00', difference: '115.44',
    });
  });
});
