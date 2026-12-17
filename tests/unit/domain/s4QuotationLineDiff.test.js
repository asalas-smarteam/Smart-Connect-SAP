import { PermanentWebhookError } from '../../../src/shared/errors/index.js';
import {
  assertS4QuotationIsEditable,
  buildS4LinkLinesFromQuotation,
  planS4QuotationLineChanges,
} from '../../../src/domain/orders/s4-quotation-line-diff.service.js';

const productMappings = [
  { sourceField: 'ItemCode', targetField: 'hs_sku' },
  { sourceField: 'Quantity', targetField: 'quantity' },
];

function sapItem(lineNum, overrides = {}) {
  return {
    lineNum,
    material: `A${lineNum}`,
    plant: null,
    quantity: 1,
    status: 'A',
    rejectionReason: null,
    pricing: [
      { conditionType: 'ZPR0', rate: 10, currency: 'USD', step: '11', counter: '1' },
      { conditionType: 'MWST', rate: 12, currency: null, step: '900', counter: '1' },
    ],
    ...overrides,
  };
}

function lineItem(id, sku, quantity, price) {
  return { hubspot_id: id, hs_sku: sku, quantity: String(quantity), price: String(price) };
}

const link = [
  { hubspotLineItemId: 'li-1', sapLineNum: 10, sku: 'A10' },
  { hubspotLineItemId: 'li-2', sapLineNum: 20, sku: 'A20' },
];

function plan(overrides = {}) {
  return planS4QuotationLineChanges({
    linkLines: link,
    sapItems: [sapItem(10), sapItem(20)],
    lineItems: [lineItem('li-1', 'A10', 1, 10), lineItem('li-2', 'A20', 1, 10)],
    itemContext: { productMappings, lineMappings: [], warehouseFields: [], priceConditionType: 'ZPR0', transactionCurrency: 'USD' },
    ...overrides,
  });
}

describe('planS4QuotationLineChanges', () => {
  it('plans nothing when quantities and prices are unchanged, comparing numerically', () => {
    const result = plan({ sapItems: [sapItem(10, { quantity: 1 }), sapItem(20)] });
    expect(result).toEqual({ updates: [], additions: [], removals: [] });
  });

  it('plans a quantity update and a price update with the pricing element keys', () => {
    const result = plan({
      lineItems: [lineItem('li-1', 'A10', 3, 10), lineItem('li-2', 'A20', 1, 17.5)],
    });

    expect(result.updates).toEqual([
      { lineNum: 10, quantity: 3 },
      { lineNum: 20, price: 17.5, pricing: { step: '11', counter: '1' } },
    ]);
    expect(result.additions).toEqual([]);
    expect(result.removals).toEqual([]);
  });

  it('plans additions after the highest existing item number, built like at creation', () => {
    const result = plan({
      lineItems: [
        lineItem('li-1', 'A10', 1, 10),
        lineItem('li-2', 'A20', 1, 10),
        lineItem('li-3', 'A30', 2, 4),
        lineItem('li-4', 'A40', 1, 1),
      ],
    });

    expect(result.additions.map((a) => [a.hubspotLineItemId, a.lineNum])).toEqual([['li-3', 30], ['li-4', 40]]);
    expect(result.additions[0].item).toEqual({
      SalesQuotationItem: '000030',
      Material: 'A30',
      RequestedQuantity: '2',
      to_PricingElement: [{ ConditionType: 'ZPR0', ConditionRateValue: '4', ConditionCurrency: 'USD' }],
    });
  });

  it('numbers additions from the highest SAP item, not from the link', () => {
    const result = plan({
      sapItems: [sapItem(10), sapItem(20), sapItem(70)],
      lineItems: [lineItem('li-1', 'A10', 1, 10), lineItem('li-2', 'A20', 1, 10), lineItem('li-3', 'A30', 1, 1)],
    });
    expect(result.additions[0].lineNum).toBe(80);
  });

  it('plans removal of mapped lines missing from the deal', () => {
    const result = plan({ lineItems: [lineItem('li-1', 'A10', 1, 10)] });
    expect(result.removals).toEqual([20]);
  });

  it('leaves SAP items the link does not know untouched', () => {
    const result = plan({
      sapItems: [sapItem(10), sapItem(20), sapItem(30)],
      lineItems: [lineItem('li-1', 'A10', 1, 10), lineItem('li-2', 'A20', 1, 10)],
    });
    expect(result.removals).toEqual([]);
  });

  it('replaces the item when the same line item now points to another material', () => {
    const result = plan({
      lineItems: [lineItem('li-1', 'B99', 1, 10), lineItem('li-2', 'A20', 1, 10)],
    });

    expect(result.additions.map((a) => [a.hubspotLineItemId, a.lineNum, a.item.Material])).toEqual([['li-1', 30, 'B99']]);
    expect(result.removals).toEqual([10]);
  });

  // A link line pointing at an item number SAP does not have (e.g. a legacy link that stored the
  // array index) must stop the edit: treating it as new would duplicate every line in SAP.
  it('fails naming the line when a mapped item number does not exist in SAP', () => {
    expect(() => plan({
      linkLines: [
        { hubspotLineItemId: 'li-1', sapLineNum: 0 },
        { hubspotLineItemId: 'li-2', sapLineNum: 1 },
      ],
    })).toThrow(/li-1.*item 0|item 0.*li-1/);
  });

  it('does not touch prices when no price condition is configured', () => {
    const result = plan({
      itemContext: { productMappings, lineMappings: [], warehouseFields: [], priceConditionType: null },
      lineItems: [lineItem('li-1', 'A10', 1, 99), lineItem('li-2', 'A20', 1, 10)],
    });
    expect(result.updates).toEqual([]);
  });

  it('fails when a price must change but the item has no price condition to patch', () => {
    expect(() => plan({
      sapItems: [sapItem(10, { pricing: [] }), sapItem(20)],
      lineItems: [lineItem('li-1', 'A10', 1, 99), lineItem('li-2', 'A20', 1, 10)],
    })).toThrow(PermanentWebhookError);
  });

  it('fails instead of emptying the quotation', () => {
    expect(() => plan({ lineItems: [] })).toThrow(/at least one line item/i);
  });

  it('fails when a line item carries no HubSpot id', () => {
    expect(() => plan({ lineItems: [{ hs_sku: 'A10', quantity: '1', price: '10' }] }))
      .toThrow(PermanentWebhookError);
  });
});

describe('assertS4QuotationIsEditable', () => {
  const header = { overallStatus: 'A' };
  const changes = { updates: [{ lineNum: 10, quantity: 2 }], additions: [], removals: [20] };

  it('accepts an open quotation with open items', () => {
    expect(() => assertS4QuotationIsEditable({
      quotationId: '1', header, items: [sapItem(10), sapItem(20)], changes,
    })).not.toThrow();
  });

  it.each(['B', 'C', null])('rejects a header status of %s', (overallStatus) => {
    expect(() => assertS4QuotationIsEditable({
      quotationId: '1', header: { overallStatus }, items: [sapItem(10), sapItem(20)], changes,
    })).toThrow(/not editable/);
  });

  it('rejects when an item that must change is not open', () => {
    expect(() => assertS4QuotationIsEditable({
      quotationId: '1', header, items: [sapItem(10, { status: 'C' }), sapItem(20)], changes,
    })).toThrow(/item 10/);
  });

  it('rejects when an item that must change was rejected', () => {
    expect(() => assertS4QuotationIsEditable({
      quotationId: '1', header, items: [sapItem(10), sapItem(20, { rejectionReason: '01' })], changes,
    })).toThrow(/item 20/);
  });

  it('ignores items the changes do not touch', () => {
    expect(() => assertS4QuotationIsEditable({
      quotationId: '1', header, items: [sapItem(10), sapItem(20), sapItem(30, { status: 'C' })], changes,
    })).not.toThrow();
  });
});

describe('buildS4LinkLinesFromQuotation', () => {
  it('mirrors the fresh SAP items keeping and adding HubSpot ids', () => {
    const lines = buildS4LinkLinesFromQuotation({
      items: [sapItem(10, { quantity: 3, plant: '1000' }), sapItem(30)],
      previousLines: link,
      additions: [{ hubspotLineItemId: 'li-3', lineNum: 30 }],
      lineItems: [{ hubspot_id: 'li-3', hs_product_id: 'p-3' }],
      priceConditionType: 'ZPR0',
    });

    expect(lines).toEqual([
      { hubspotLineItemId: 'li-1', hubspotProductId: null, sku: 'A10', sapLineNum: 10, quantity: 3, unitPrice: 10, warehouseCode: '1000' },
      { hubspotLineItemId: 'li-3', hubspotProductId: 'p-3', sku: 'A30', sapLineNum: 30, quantity: 1, unitPrice: 10, warehouseCode: null },
    ]);
  });

  it('stores a null price when the item has no price condition', () => {
    const [line] = buildS4LinkLinesFromQuotation({
      items: [sapItem(10, { pricing: [] })],
      previousLines: link,
      additions: [],
      lineItems: [],
      priceConditionType: 'ZPR0',
    });
    expect(line.unitPrice).toBeNull();
  });
});
