import { resolveS4RequiredHeaderFields } from '../../../src/domain/orders/s4-sales-document-builder.service.js';

// Invented codes: the real ones live in the tenant configuration, never in the code.
const baseConfig = {
  quotationType: 'ZQ01',
  salesOrganization: 'AAAA',
  distributionChannel: '01',
  division: 'SC',
};
const table = { 'AAAA/02': 'ZQ02', 'BBBB/01': 'ZQ03', '02': 'ZQ04' };
const typeOf = (mappedDealFields, salesDocumentConfig) => resolveS4RequiredHeaderFields({
  mappedDealFields, salesDocumentConfig,
}).SalesQuotationType;

describe('quotation type by sales area (table on)', () => {
  const config = { ...baseConfig, quotationTypeBySalesArea: table };

  it('uses ORG/CHANNEL first', () => {
    expect(typeOf({ SalesOrganization: 'AAAA', DistributionChannel: '02' }, config)).toBe('ZQ02');
    expect(typeOf({ SalesOrganization: 'bbbb', DistributionChannel: '01' }, config)).toBe('ZQ03');
  });

  it('falls back to CHANNEL when there is no ORG/CHANNEL entry', () => {
    expect(typeOf({ SalesOrganization: 'CCCC', DistributionChannel: '02' }, config)).toBe('ZQ04');
  });

  it('falls back to quotationType when the area is not in the table', () => {
    expect(typeOf({ SalesOrganization: 'CCCC', DistributionChannel: '01' }, config)).toBe('ZQ01');
    expect(typeOf({}, config)).toBe('ZQ01');
  });

  it('keeps the deal mapping above the table', () => {
    expect(typeOf({ SalesQuotationType: 'ZQ09', SalesOrganization: 'AAAA', DistributionChannel: '02' }, config)).toBe('ZQ09');
  });

  it('takes the organization and channel from the config when the deal does not bring them', () => {
    expect(typeOf({}, { ...config, salesOrganization: 'BBBB' })).toBe('ZQ03');
  });

  it('uses the table even when quotationType is not configured', () => {
    expect(typeOf({ SalesOrganization: 'AAAA', DistributionChannel: '02' }, { ...config, quotationType: null })).toBe('ZQ02');
  });

  it('still fails naming the field when nothing resolves a type', () => {
    expect(() => typeOf({}, { ...config, quotationType: null })).toThrow(/SalesQuotationType/);
  });
});

describe('quotation type by sales area (table off)', () => {
  it.each([
    ['absent', undefined],
    ['empty', {}],
    ['not an object', 'AAAA/02'],
  ])('keeps quotationType as before when the table is %s', (_label, quotationTypeBySalesArea) => {
    const config = { ...baseConfig, quotationTypeBySalesArea };

    expect(typeOf({ SalesOrganization: 'AAAA', DistributionChannel: '02' }, config)).toBe('ZQ01');
    expect(typeOf({}, config)).toBe('ZQ01');
  });

  it('keeps the deal mapping above quotationType', () => {
    expect(typeOf({ SalesQuotationType: 'ZQ09' }, baseConfig)).toBe('ZQ09');
  });
});
