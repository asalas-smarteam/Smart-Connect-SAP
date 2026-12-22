import {
  assertS4AllowedValues,
  assertS4TaxIdentification,
  resolveS4AccountingClerk,
  resolveS4FiscalClassification,
  splitS4OrganizationName,
} from '../../../src/domain/business-partners/s4-business-partner-rules.service.js';
import { PermanentWebhookError } from '../../../src/shared/errors/index.js';

const VALIDATION = {
  enabled: true,
  byTaxType: { DO1: { digits: 9, label: 'RNC' }, DO2: { digits: 11, label: 'cédula' } },
};
const company = (type, number) => ({
  'to_BusinessPartnerTax.BPTaxType': type,
  'to_BusinessPartnerTax.BPTaxNumber': number,
});
const check = (type, number, extra = {}) => () => assertS4TaxIdentification({
  mappedCompany: company(type, number), validation: VALIDATION, ...extra,
});

describe('assertS4TaxIdentification', () => {
  it('accepts an RNC with 9 digits and a cédula with 11, leading zeros included', () => {
    expect(check('DO1', '000012342')).not.toThrow();
    expect(check('DO2', '00112345678')).not.toThrow();
  });

  it.each([['DO1', '12345678'], ['DO1', '1234567890'], ['DO1', '131-99999-9'], ['DO1', '13199999A']])(
    'rejects %s "%s" and says 9 digits',
    (type, number) => expect(check(type, number)).toThrow('debe tener 9 dígitos')
  );

  it.each([['DO2', '001123456'], ['DO2', '001-1234567-8']])(
    'rejects %s "%s" and says 11 digits',
    (type, number) => expect(check(type, number)).toThrow('debe tener 11 dígitos')
  );

  it('rejects an empty number or type with a permanent error', () => {
    expect(check('DO1', '  ')).toThrow('no tiene número de identificación fiscal');
    expect(check('', '131999999')).toThrow('no tiene tipo de identificación fiscal');
    expect(check('DO1', '')).toThrow(PermanentWebhookError);
  });

  it('does not count digits for a type without a rule', () => {
    expect(check('GT1', '1234567-8')).not.toThrow();
    expect(check('DO3', 'AB123456')).not.toThrow();
  });

  it('lets a person without a number through and does nothing when it is off', () => {
    expect(check('', '', { category: 'person' })).not.toThrow();
    expect(check('DO1', '1', { validation: undefined })).not.toThrow();
  });
});

describe('splitS4OrganizationName', () => {
  it('keeps a name of up to 40 characters in the first field', () => {
    expect(splitS4OrganizationName('A'.repeat(40))).toEqual({ OrganizationBPName1: 'A'.repeat(40) });
  });

  it('splits at the last space that fits', () => {
    const result = splitS4OrganizationName('INDUSTRIAS QUIMICAS Y AGROPECUARIAS DEL CARIBE ORIENTAL SRL');
    expect(result).toEqual({
      OrganizationBPName1: 'INDUSTRIAS QUIMICAS Y AGROPECUARIAS DEL',
      OrganizationBPName2: 'CARIBE ORIENTAL SRL',
    });
  });

  it('cuts at 40 when a word cut would not leave room, and never loses characters', () => {
    const name = `${'A'.repeat(30)} ${'B'.repeat(49)}`;
    const result = splitS4OrganizationName(name);
    expect(result.OrganizationBPName1 + result.OrganizationBPName2).toBe(name);
    expect(result.OrganizationBPName2).toHaveLength(40);
  });

  it('rejects more than 80 characters instead of cutting the name', () => {
    expect(() => splitS4OrganizationName('A'.repeat(81))).toThrow('81 caracteres');
  });
});

describe('assertS4AllowedValues', () => {
  const allowedValues = { Currency: ['DOP', 'USD'], PriceListType: ['ZA', 'ZB'] };

  it('names the field and lists the allowed values', () => {
    expect(() => assertS4AllowedValues({ salesArea: { Currency: 'MXN' }, allowedValues }))
      .toThrow('"MXN" de moneda no existe en SAP. Valores permitidos: DOP, USD.');
  });

  it('accepts catalog values, empty fields and a tenant without catalogs', () => {
    expect(() => assertS4AllowedValues({ salesArea: { Currency: 'USD' }, allowedValues })).not.toThrow();
    expect(() => assertS4AllowedValues({ salesArea: { Currency: 'MXN' } })).not.toThrow();
  });
});

describe('resolveS4FiscalClassification', () => {
  const rule = {
    enabled: true,
    default: '31',
    exempt: '44',
    byDistributionChannel: { '02': '46' },
    excludedSalesOrganizations: ['MQGT', 'FQCR'],
    exemptProperty: 'cliente_exento',
  };
  const resolve = (org, channel, exempt) => resolveS4FiscalClassification({
    company: { cliente_exento: exempt },
    salesArea: { salesOrganization: org, distributionChannel: channel },
    rule,
  });

  it.each([
    ['TMDO', '01', '', '31', false],
    ['TMDO', '02', '', '46', false],
    ['TMDO', '03', '', '31', false],
    ['TMDO', '01', 'true', '44', true],
    ['TMDO', '02', 'true', '46', true],
    ['MQGT', '01', '', null, false],
    ['MQGT', '02', '', null, false],
    ['FQCR', '02', '', null, false],
  ])('%s/%s exempt=%s', (org, channel, exempt, taxNumberType, isExempt) => {
    expect(resolve(org, channel, exempt)).toEqual({ exempt: isExempt, taxNumberType });
  });

  it('returns null when it is off', () => {
    expect(resolveS4FiscalClassification({ company: {}, salesArea: {} })).toBeNull();
  });
});

describe('resolveS4AccountingClerk', () => {
  const accountingClerk = {
    enabled: true,
    onMissing: 'reject',
    bySalesOrganization: {
      MQGT: { '*': '10081' }, TMDO: { '01': '10080', '02': '10078' }, MQDO: { '02': '10078' },
    },
  };
  const resolve = (org, channel, extra = {}) => resolveS4AccountingClerk({
    salesArea: { salesOrganization: org, distributionChannel: channel },
    accountingClerk: { ...accountingClerk, ...extra },
  });

  it('crosses organization and channel, and derives the ones with a single value', () => {
    expect(resolve('TMDO', '01')).toBe('10080');
    expect(resolve('TMDO', '02')).toBe('10078');
    expect(resolve('MQGT', '03')).toBe('10081');
  });

  it('rejects or only reports a combination without value, as configured', () => {
    expect(() => resolve('MQDO', '01')).toThrow('sociedad MQDO en el canal 01');
    expect(resolve('MQDO', '01', { onMissing: 'warn' })).toBeNull();
  });
});
