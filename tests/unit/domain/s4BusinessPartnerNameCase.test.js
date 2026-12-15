import { buildS4BusinessPartnerCreatePayload } from '../../../src/domain/business-partners/s4-business-partner-payload.service.js';

const BASE_CONFIG = {
  defaults: {
    BusinessPartner: { BusinessPartnerCategory: '2' },
  },
};

const salesArea = { salesOrganization: 'ORGA', distributionChannel: '01', division: '00' };

const build = ({ mapped = {}, creationConfig = BASE_CONFIG, category } = {}) =>
  buildS4BusinessPartnerCreatePayload({
    mappedCompany: mapped,
    creationConfig,
    salesArea,
    ...(category ? { category } : {}),
  });

const withFlag = (flag) => ({ ...BASE_CONFIG, uppercaseOrganizationName: flag });

describe('uppercaseOrganizationName', () => {
  it('uppercases OrganizationBPName1 and keeps accents when the flag is true', () => {
    const payload = build({
      mapped: { OrganizationBPName1: 'Distribuidora Ñandú S.A.' },
      creationConfig: withFlag(true),
    });

    expect(payload.OrganizationBPName1).toBe('DISTRIBUIDORA ÑANDÚ S.A.');
  });

  it.each([[undefined], [false]])('leaves the name unchanged when the flag is %p', (flag) => {
    const payload = build({
      mapped: { OrganizationBPName1: 'Distribuidora Ñandú S.A.' },
      creationConfig: withFlag(flag),
    });

    expect(payload.OrganizationBPName1).toBe('Distribuidora Ñandú S.A.');
  });

  it.each([['true'], [1], ['yes']])('ignores the non-boolean value %p', (flag) => {
    const payload = build({
      mapped: { OrganizationBPName1: 'Acme Trading' },
      creationConfig: withFlag(flag),
    });

    expect(payload.OrganizationBPName1).toBe('Acme Trading');
  });

  it('uppercases the name that falls back to BusinessPartnerFullName', () => {
    const payload = build({
      mapped: { BusinessPartnerFullName: 'Comercial Peña Ltda' },
      creationConfig: withFlag(true),
    });

    expect(payload.OrganizationBPName1).toBe('COMERCIAL PEÑA LTDA');
  });

  it('does not touch OrganizationBPName2', () => {
    const payload = build({
      mapped: { OrganizationBPName1: 'Acme Trading', OrganizationBPName2: 'Branch Norte' },
      creationConfig: withFlag(true),
    });

    expect(payload.OrganizationBPName1).toBe('ACME TRADING');
    expect(payload.OrganizationBPName2).toBe('Branch Norte');
  });

  it('does not touch person names', () => {
    const payload = build({
      mapped: { FirstName: 'Ana María', LastName: 'Pérez' },
      creationConfig: withFlag(true),
      category: 'person',
    });

    expect(payload.FirstName).toBe('Ana María');
    expect(payload.LastName).toBe('Pérez');
    expect(payload.OrganizationBPName1).toBeUndefined();
  });

  it('keeps the name absent when it is empty instead of inventing one', () => {
    expect(() =>
      build({ mapped: { OrganizationBPName1: '   ' }, creationConfig: withFlag(true) })
    ).toThrow(/nombre de la empresa/);
  });
});
