import { assertS4ExportIncoterm } from '../../../src/domain/orders/s4-export-incoterm.service.js';

// Invented organizations: the real ones live in the tenant configuration.
const check = { enabled: true, distributionChannels: ['02'], exceptSalesOrganizations: ['BBBB', 'CCCC'] };
const run = (overrides = {}) => assertS4ExportIncoterm({
  mappedDealFields: { IncotermsClassification: 'FOB' },
  incotermCheck: check,
  salesOrganization: 'AAAA',
  distributionChannel: '02',
  ...overrides,
});

describe('assertS4ExportIncoterm with the option on', () => {
  it('accepts an export quotation with an incoterm', () => {
    expect(() => run()).not.toThrow();
  });

  it.each([[undefined], [null], [''], ['   ']])('rejects an export quotation with incoterm %j', (incoterm) => {
    expect(() => run({ mappedDealFields: { IncotermsClassification: incoterm } }))
      .toThrow(/canal 02 no tiene incoterm/);
    expect(() => run({ mappedDealFields: {} })).toThrow(/incoterm/);
  });

  it('rejects with a permanent error so the event is not retried', () => {
    expect.assertions(1);
    try {
      run({ mappedDealFields: {} });
    } catch (error) {
      expect(error.name).toMatch(/Permanent/);
    }
  });

  it('does not ask for the incoterm in an excepted sales organization', () => {
    expect(() => run({ salesOrganization: 'BBBB', mappedDealFields: {} })).not.toThrow();
    expect(() => run({ salesOrganization: 'cccc', mappedDealFields: {} })).not.toThrow();
  });

  it('does not ask for the incoterm in a channel that is not listed', () => {
    expect(() => run({ distributionChannel: '01', mappedDealFields: {} })).not.toThrow();
    expect(() => run({ distributionChannel: null, mappedDealFields: {} })).not.toThrow();
  });

  it('rejects an export quotation without sales organization when the incoterm is empty', () => {
    expect(() => run({ salesOrganization: null, mappedDealFields: {} })).toThrow(/incoterm/);
  });

  it('supports several channels', () => {
    const several = { ...check, distributionChannels: ['02', '03'] };
    expect(() => run({ incotermCheck: several, distributionChannel: '03', mappedDealFields: {} })).toThrow(/canal 03/);
  });
});

describe('assertS4ExportIncoterm with the option off', () => {
  it.each([
    ['not configured', undefined],
    ['disabled', { ...check, enabled: false }],
    ['not a boolean true', { ...check, enabled: 'true' }],
    ['empty object', {}],
  ])('accepts an export quotation without incoterm when %s', (_label, incotermCheck) => {
    expect(() => run({ incotermCheck, mappedDealFields: {} })).not.toThrow();
  });
});
