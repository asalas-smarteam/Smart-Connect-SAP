import { buildSellerPriceNote } from '../../../src/domain/prices/sellerPriceNote.service.js';
import { NO_PRICE_REASON } from '../../../src/domain/prices/price-note-reasons.service.js';

const salesArea = { salesOrganization: 'P100', distributionChannel: '01', division: 'SC' };
const converted = (itemCode, overrides = {}) => ({
  itemCode,
  fromCurrency: 'USD',
  toCurrency: 'DOP',
  originalPrice: 10,
  convertedPrice: 602.5,
  multiplier: 60.25,
  rateDate: '2026-12-24',
  ...overrides,
});
const base = { customer: 'C1', salesArea, priceListType: 'ZC', updatedCount: 1 };

describe('seller price note with converted lines', () => {
  it('nothing converted and nothing else to tell: no note (unchanged)', () => {
    expect(buildSellerPriceNote({ ...base, convertedLineItems: [] })).toBeNull();
  });

  it('only conversions: a note of its own kind', () => {
    const note = buildSellerPriceNote({ ...base, convertedLineItems: [converted('MAT1')] });

    expect(note.kind).toBe('converted');
    expect(note.body).toContain('1 USD = 60.25 DOP, vigente al 2026-12-24.');
  });

  it('omits the date when the rate has none', () => {
    const note = buildSellerPriceNote({ ...base, convertedLineItems: [converted('MAT1', { rateDate: null })] });

    expect(note.body).toContain('1 USD = 60.25 DOP.');
    expect(note.body).not.toContain('vigente');
  });

  it('with skipped lines the partial note carries the conversion section too', () => {
    const note = buildSellerPriceNote({
      ...base,
      skippedLineItems: [{ itemCode: 'MAT9', reason: NO_PRICE_REASON }],
      convertedLineItems: [converted('MAT1')],
    });

    expect(note.kind).toBe('partial');
    expect(note.body).toContain('SAP no tiene un precio vigente para este producto');
    expect(note.body).toContain('<strong>MAT1</strong>: precio unitario original USD 10.00, convertido DOP 602.50');
  });

  it('a new customer note carries it too', () => {
    const note = buildSellerPriceNote({ ...base, newCustomer: true, convertedLineItems: [converted('MAT1')] });

    expect(note.kind).toBe('newCustomer');
    expect(note.body).toContain('convertido DOP 602.50');
  });

  it('a failure note never mentions conversions', () => {
    const note = buildSellerPriceNote({
      ...base, fatalErrorMessage: 'boom', convertedLineItems: [converted('MAT1')],
    });

    expect(note.kind).toBe('failure');
    expect(note.body).not.toContain('convertid');
  });

  it('signatures: the same facts give the same signature in any line order; other facts change it', () => {
    const one = buildSellerPriceNote({ ...base, convertedLineItems: [converted('MAT1'), converted('MAT2')] });
    const same = buildSellerPriceNote({ ...base, convertedLineItems: [converted('MAT2'), converted('MAT1')] });
    const newRate = buildSellerPriceNote({
      ...base, convertedLineItems: [converted('MAT1', { multiplier: 61 }), converted('MAT2', { multiplier: 61 })],
    });
    const newPrice = buildSellerPriceNote({
      ...base, convertedLineItems: [converted('MAT1', { convertedPrice: 700 }), converted('MAT2')],
    });

    expect(same.signature).toBe(one.signature);
    expect(newRate.signature).not.toBe(one.signature);
    expect(newPrice.signature).not.toBe(one.signature);
  });

  it('signatures of notes without conversions are the ones from before', () => {
    const skippedLineItems = [{ itemCode: 'MAT9', reason: NO_PRICE_REASON }];
    const plain = buildSellerPriceNote({ ...base, skippedLineItems });
    const empty = buildSellerPriceNote({ ...base, skippedLineItems, convertedLineItems: [] });

    expect(empty.signature).toBe(plain.signature);
    expect(plain.signature).toBe(JSON.stringify(['partial', 'C1', 'P100/01/SC', 'ZC', 0, 1, [
      ['noPrice||', ['MAT9'], 0],
    ]]));
  });

  it('groups lines by currency pair and rate, one paragraph each, and caps the listed lines', () => {
    const lines = Array.from({ length: 22 }, (_, index) => converted(`M${index}`));
    const note = buildSellerPriceNote({
      ...base,
      convertedLineItems: [...lines, converted('G1', { fromCurrency: 'GTQ', multiplier: 7.8 })],
    });

    expect(note.body.match(/<ul>/g)).toHaveLength(2);
    expect(note.body).toContain('1 GTQ = 7.8 DOP');
    expect(note.body).toContain('<li>2 más</li>');
  });

  it('escapes the product code', () => {
    const note = buildSellerPriceNote({ ...base, convertedLineItems: [converted('<b>X')] });

    expect(note.body).toContain('&lt;b&gt;X');
  });
});
