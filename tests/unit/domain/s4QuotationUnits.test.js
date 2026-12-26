import {
  buildS4QuotationItem,
  buildS4QuotationPayload,
  collectS4Materials,
} from '../../../src/domain/orders/s4-sales-document-builder.service.js';
import { buildS4LinkLinesFromQuotation, planS4QuotationLineChanges } from '../../../src/domain/orders/s4-quotation-line-diff.service.js';

const productMappings = [
  { sourceField: 'ItemCode', targetField: 'hs_sku' },
  { sourceField: 'Quantity', targetField: 'quantity' },
];
const baseContext = {
  productMappings, lineMappings: [], warehouseFields: [], priceConditionType: 'ZPR0', transactionCurrency: 'USD',
};
const line = { hubspot_id: 'li-1', hs_sku: 'M1', quantity: '1', price: '1.02' };
const both = { priceUnit: true, quantityUnit: true };

describe('buildS4QuotationItem units', () => {
  const build = (context = {}, lineItem = line) => buildS4QuotationItem({
    lineItem, lineNum: 10, ...baseContext, ...context,
  });

  it('options off: identical to the item without any unit context', () => {
    const plain = build();
    const off = build({ unitOptions: { priceUnit: false, quantityUnit: false }, unitsByMaterial: { M1: 'KG' } });

    expect(JSON.stringify(off)).toBe(JSON.stringify(plain));
    expect(plain).toEqual({
      SalesQuotationItem: '000010',
      Material: 'M1',
      RequestedQuantity: '1',
      to_PricingElement: [{ ConditionType: 'ZPR0', ConditionRateValue: '1.02', ConditionCurrency: 'USD' }],
    });
  });

  it('options on but no unit known for the material: identical to today', () => {
    const plain = build();
    const item = build({ unitOptions: both, unitsByMaterial: {} });

    expect(JSON.stringify(item)).toBe(JSON.stringify(plain));
  });

  it('priceUnit alone: the price condition carries quantity 1 and the unit', () => {
    const item = build({ unitOptions: { priceUnit: true }, unitsByMaterial: { M1: 'KG' } });

    expect(item).not.toHaveProperty('RequestedQuantityUnit');
    expect(item.to_PricingElement).toEqual([{
      ConditionType: 'ZPR0',
      ConditionRateValue: '1.02',
      ConditionCurrency: 'USD',
      ConditionQuantity: '1',
      ConditionQuantityUnit: 'KG',
    }]);
  });

  it('quantityUnit alone: only the item carries the unit', () => {
    const item = build({ unitOptions: { quantityUnit: true }, unitsByMaterial: { M1: 'GLN' } });

    expect(item.RequestedQuantityUnit).toBe('GLN');
    expect(item.to_PricingElement[0]).not.toHaveProperty('ConditionQuantityUnit');
    expect(item.to_PricingElement[0]).not.toHaveProperty('ConditionQuantity');
  });

  it('both: the same unit (not a hard-coded one) goes to the item and the condition', () => {
    const item = build({ unitOptions: both, unitsByMaterial: { M1: 'UN' } });

    expect(item.RequestedQuantityUnit).toBe('UN');
    expect(item.to_PricingElement[0]).toMatchObject({ ConditionQuantity: '1', ConditionQuantityUnit: 'UN' });
  });

  it('does not invent a price condition when the line has no price', () => {
    const item = build(
      { unitOptions: both, unitsByMaterial: { M1: 'KG' } },
      { hubspot_id: 'li-1', hs_sku: 'M1', quantity: '1' }
    );

    expect(item).not.toHaveProperty('to_PricingElement');
    expect(item.RequestedQuantityUnit).toBe('KG');
  });
});

describe('buildS4QuotationPayload units', () => {
  const buildPayload = (unitContext) => buildS4QuotationPayload({
    soldToParty: '100053',
    lineItems: [line],
    productMappings,
    mappedDealFields: { TransactionCurrency: 'USD' },
    salesDocumentConfig: {
      quotationType: 'AGN', salesOrganization: 'ORG', distributionChannel: '01', division: '00', priceConditionType: 'ZPR0',
    },
    unitContext,
  });

  it('is byte-identical with no unit context and with both options off', () => {
    expect(JSON.stringify(buildPayload(undefined))).toBe(JSON.stringify(buildPayload(null)));
    expect(JSON.stringify(buildPayload({ unitOptions: { priceUnit: false, quantityUnit: false }, unitsByMaterial: { M1: 'KG' } })))
      .toBe(JSON.stringify(buildPayload(undefined)));
  });

  it('puts the units into every item when on', () => {
    const payload = buildPayload({ unitOptions: both, unitsByMaterial: { M1: 'KG' } });

    expect(payload.to_Item[0]).toMatchObject({
      RequestedQuantityUnit: 'KG',
      to_PricingElement: [{ ConditionQuantity: '1', ConditionQuantityUnit: 'KG' }],
    });
  });
});

describe('collectS4Materials', () => {
  it('returns the unique materials the builder would use, skipping lines without one', () => {
    const materials = collectS4Materials({
      lineItems: [line, { ...line, hubspot_id: 'li-2' }, { hubspot_id: 'li-3', hs_sku: 'M2' }, { hubspot_id: 'li-4' }],
      productMappings,
    });

    expect(materials).toEqual(['M1', 'M2']);
  });
});

describe('planS4QuotationLineChanges units', () => {
  const pricing = (overrides = {}) => ({
    conditionType: 'ZPR0', rate: 1.02, currency: 'USD', step: '11', counter: '1',
    quantity: 1, quantityUnit: 'KG', isManual: true, ...overrides,
  });
  const sapItem = (overrides = {}) => ({
    lineNum: 10, material: 'M1', plant: null, quantity: 1, quantityUnit: 'KG', status: 'A', rejectionReason: null,
    pricing: [pricing()], ...overrides,
  });
  const link = [{ hubspotLineItemId: 'li-1', sapLineNum: 10, sku: 'M1' }];
  const plan = ({ items = [sapItem()], context = {}, lineItems = [line] } = {}) => planS4QuotationLineChanges({
    linkLines: link,
    sapItems: items,
    lineItems,
    itemContext: { ...baseContext, ...context },
  });
  const on = { unitOptions: both, unitsByMaterial: { M1: 'KG' } };

  it('options off: an item priced per 1000 KG with the same amount plans nothing (as today)', () => {
    const items = [sapItem({ pricing: [pricing({ quantity: 1000 })] })];

    expect(plan({ items })).toEqual({ updates: [], additions: [], removals: [] });
  });

  it('priceUnit on: same amount but priced per 1000 KG plans a pricing patch with the unit', () => {
    const items = [sapItem({ pricing: [pricing({ quantity: 1000 })] })];
    const { updates } = plan({ items, context: { unitOptions: { priceUnit: true }, unitsByMaterial: { M1: 'KG' } } });

    expect(updates).toEqual([{
      lineNum: 10,
      price: 1.02,
      pricing: { step: '11', counter: '1' },
      priceUnit: { quantity: 1, unit: 'KG' },
    }]);
  });

  it('priceUnit on: a different unit with quantity 1 also plans a patch', () => {
    const items = [sapItem({ pricing: [pricing({ quantityUnit: 'BOA' })] })];
    const { updates } = plan({ items, context: { unitOptions: { priceUnit: true }, unitsByMaterial: { M1: 'KG' } } });

    expect(updates[0].priceUnit).toEqual({ quantity: 1, unit: 'KG' });
  });

  it('priceUnit on: already per 1 KG with the same amount plans nothing', () => {
    expect(plan({ context: on })).toEqual({ updates: [], additions: [], removals: [] });
  });

  it('priceUnit on: a real price change still carries the unit', () => {
    const { updates } = plan({ lineItems: [{ ...line, price: '2' }], context: on });

    expect(updates[0]).toMatchObject({ price: 2, priceUnit: { quantity: 1, unit: 'KG' } });
  });

  it('quantityUnit on: another sales unit plans the unit with the quantity', () => {
    const items = [sapItem({ quantityUnit: 'BOA' })];
    const { updates } = plan({ items, context: { unitOptions: { quantityUnit: true }, unitsByMaterial: { M1: 'KG' } } });

    expect(updates).toEqual([{ lineNum: 10, quantity: 1, quantityUnit: 'KG' }]);
  });

  it('quantityUnit on: the same unit plans nothing', () => {
    expect(plan({ context: { unitOptions: { quantityUnit: true }, unitsByMaterial: { M1: 'KG' } } }))
      .toEqual({ updates: [], additions: [], removals: [] });
  });

  it('no unit known for the material: nothing about units is compared', () => {
    const items = [sapItem({ quantityUnit: 'BOA', pricing: [pricing({ quantity: 1000 })] })];

    expect(plan({ items, context: { unitOptions: both, unitsByMaterial: {} } }))
      .toEqual({ updates: [], additions: [], removals: [] });
  });

  const twoElements = () => [sapItem({
    pricing: [
      pricing({ rate: 1020, quantity: 1000, step: '10', counter: '1', isManual: false }),
      pricing({ rate: 1.02, step: '11', counter: '2', isManual: true }),
    ],
  })];

  it('priceUnit off: the first (automatic) ZPR0 is compared and patched, as on main', () => {
    const { updates } = plan({ items: twoElements(), lineItems: [{ ...line, price: '3' }] });

    expect(updates).toEqual([{ lineNum: 10, price: 3, pricing: { step: '10', counter: '1' } }]);
    // The manual one already matches 1.02, but it is not the element looked at.
    expect(plan({ items: twoElements() }).updates).toEqual([
      { lineNum: 10, price: 1.02, pricing: { step: '10', counter: '1' } },
    ]);
  });

  it('priceUnit on: the MANUAL ZPR0 is chosen, also when no unit was found', () => {
    const context = { unitOptions: { priceUnit: true }, unitsByMaterial: {} };
    const { updates } = plan({ items: twoElements(), lineItems: [{ ...line, price: '3' }], context });

    expect(updates).toEqual([{ lineNum: 10, price: 3, pricing: { step: '11', counter: '2' } }]);
    expect(plan({ items: twoElements(), context }).updates).toEqual([]);
  });

  it('priceUnit on only through quantityUnit does not switch the element', () => {
    const context = { unitOptions: { quantityUnit: true }, unitsByMaterial: {} };

    expect(plan({ items: twoElements(), lineItems: [{ ...line, price: '3' }], context }).updates[0].pricing)
      .toEqual({ step: '10', counter: '1' });
  });

  it('link rebuild: unitPrice comes from the first element off, from the manual one on', () => {
    const rebuild = (extra) => buildS4LinkLinesFromQuotation({
      items: twoElements(), previousLines: link, additions: [], lineItems: [line], priceConditionType: 'ZPR0', ...extra,
    })[0].unitPrice;

    expect(rebuild({})).toBe(1020);
    expect(rebuild({ preferManualPrice: true })).toBe(1.02);
  });

  it('keeps the first ZPR0 element when none is flagged manual (as today)', () => {
    const items = [sapItem({
      pricing: [pricing({ step: '10', isManual: false }), pricing({ step: '11', isManual: false })],
    })];
    const { updates } = plan({ items, lineItems: [{ ...line, price: '3' }] });

    expect(updates[0].pricing).toEqual({ step: '10', counter: '1' });
  });

  it('a new line carries the same units as on create', () => {
    const { additions } = plan({
      lineItems: [line, { hubspot_id: 'li-9', hs_sku: 'M9', quantity: '2', price: '4' }],
      context: { unitOptions: both, unitsByMaterial: { M1: 'KG', M9: 'GLN' } },
    });

    expect(additions[0].item).toMatchObject({
      Material: 'M9',
      RequestedQuantityUnit: 'GLN',
      to_PricingElement: [{ ConditionQuantity: '1', ConditionQuantityUnit: 'GLN' }],
    });
  });
});
