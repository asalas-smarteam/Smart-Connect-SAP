import { jest } from '@jest/globals';
import { buildS4BusinessPartnerCreatePayload } from '../../../src/domain/business-partners/s4-business-partner-payload.service.js';

const CREATION_CONFIG = {
  findFallbackField: 'to_Customer.BPTaxLongNumber',
  defaults: {
    BusinessPartner: { BusinessPartnerCategory: '2', BusinessPartnerGrouping: 'ZC01' },
    BusinessPartnerRole: ['FLCU00', 'FLCU01'],
    Customer: { CustomerAccountGroup: 'ZC01' },
    CustomerCompany: { CompanyCode: '1000', ReconciliationAccount: '0012100000' },
    CustomerSalesArea: { Currency: 'GTQ', PriceListType: 'ZC' },
  },
};

const SALES_AREA = { salesOrganization: 'MQGT', distributionChannel: '01', division: '00' };

describe('buildS4BusinessPartnerCreatePayload', () => {
  it('arma el deep create con roles, dirección, cliente, sociedad y área de ventas', () => {
    const payload = buildS4BusinessPartnerCreatePayload({
      mappedCompany: {
        BusinessPartnerFullName: 'ACME S.A.',
        'to_BusinessPartnerAddress.CityName': 'Ciudad de Guatemala',
        'to_BusinessPartnerAddress.Country': 'GT',
        'to_BusinessPartnerAddress.to_EmailAddress.EmailAddress': 'compras@acme.com',
        'to_Customer.BPTaxLongNumber': '1234567-8',
      },
      creationConfig: CREATION_CONFIG,
      salesArea: SALES_AREA,
    });

    expect(payload).toEqual({
      BusinessPartnerCategory: '2',
      BusinessPartnerGrouping: 'ZC01',
      OrganizationBPName1: 'ACME S.A.',
      to_BusinessPartnerRole: [
        { BusinessPartnerRole: 'FLCU00' },
        { BusinessPartnerRole: 'FLCU01' },
      ],
      to_BusinessPartnerAddress: [{
        CityName: 'Ciudad de Guatemala',
        Country: 'GT',
        to_EmailAddress: [{ EmailAddress: 'compras@acme.com' }],
      }],
      to_Customer: {
        CustomerAccountGroup: 'ZC01',
        BPTaxLongNumber: '1234567-8',
        to_CustomerCompany: [{ CompanyCode: '1000', ReconciliationAccount: '0012100000' }],
        to_CustomerSalesArea: [{
          Currency: 'GTQ',
          PriceListType: 'ZC',
          SalesOrganization: 'MQGT',
          DistributionChannel: '01',
          Division: '00',
        }],
      },
    });
  });

  // BusinessPartnerFullName es CALCULADO y de solo lectura en A_BusinessPartner. El campo
  // escribible es OrganizationBPName1. El mapeo del tenant dice BusinessPartnerFullName porque
  // ese es el nombre que sirve para LEER, así que acá se traduce.
  it('traduce BusinessPartnerFullName a OrganizationBPName1', () => {
    const payload = buildS4BusinessPartnerCreatePayload({
      mappedCompany: { BusinessPartnerFullName: 'ACME S.A.' },
      creationConfig: CREATION_CONFIG,
      salesArea: SALES_AREA,
    });

    expect(payload.OrganizationBPName1).toBe('ACME S.A.');
    expect(payload).not.toHaveProperty('BusinessPartnerFullName');
  });

  it('respeta OrganizationBPName1 cuando el mapeo ya lo trae', () => {
    const payload = buildS4BusinessPartnerCreatePayload({
      mappedCompany: { OrganizationBPName1: 'Explícito', BusinessPartnerFullName: 'Calculado' },
      creationConfig: CREATION_CONFIG,
      salesArea: SALES_AREA,
    });

    expect(payload.OrganizationBPName1).toBe('Explícito');
  });

  // Mismo orden de precedencia que B1: el default configurado gana, el mapeo llena el resto.
  it('el default de la config gana sobre el valor mapeado', () => {
    const payload = buildS4BusinessPartnerCreatePayload({
      mappedCompany: { BusinessPartnerFullName: 'ACME', BusinessPartnerGrouping: 'ZZ99' },
      creationConfig: CREATION_CONFIG,
      salesArea: SALES_AREA,
    });

    expect(payload.BusinessPartnerGrouping).toBe('ZC01');
  });

  it('el área de ventas del documento gana sobre el default de la config', () => {
    const payload = buildS4BusinessPartnerCreatePayload({
      mappedCompany: { BusinessPartnerFullName: 'ACME' },
      creationConfig: {
        ...CREATION_CONFIG,
        defaults: {
          ...CREATION_CONFIG.defaults,
          CustomerSalesArea: { ...CREATION_CONFIG.defaults.CustomerSalesArea, SalesOrganization: 'VIEJA' },
        },
      },
      salesArea: SALES_AREA,
    });

    expect(payload.to_Customer.to_CustomerSalesArea[0].SalesOrganization).toBe('MQGT');
  });

  // El área de ventas se arma desde tres fuentes. Antes solo contaban la config y el documento,
  // y los campos mapeados desde la empresa (moneda, condición de pago, lista de precios) se
  // descartaban en silencio aunque el tenant los tuviera mapeados.
  it('conserva los campos del área de ventas que vienen mapeados desde la empresa', () => {
    const payload = buildS4BusinessPartnerCreatePayload({
      mappedCompany: {
        BusinessPartnerFullName: 'ACME',
        'to_Customer.to_CustomerSalesArea.Currency': 'DOP',
        'to_Customer.to_CustomerSalesArea.CustomerPaymentTerms': 'ZV23',
      },
      creationConfig: {
        ...CREATION_CONFIG,
        defaults: { ...CREATION_CONFIG.defaults, CustomerSalesArea: { ShippingCondition: '01' } },
      },
      salesArea: SALES_AREA,
    });

    expect(payload.to_Customer.to_CustomerSalesArea).toEqual([{
      Currency: 'DOP',
      CustomerPaymentTerms: 'ZV23',
      ShippingCondition: '01',
      SalesOrganization: 'MQGT',
      DistributionChannel: '01',
      Division: '00',
    }]);
  });

  // En el área de ventas el default de la config es el relleno: si la empresa trae el valor,
  // gana el de la empresa; si no lo trae, el mapeo lo descarta por vacío y rellena la config.
  it('el campo del área de ventas mapeado gana sobre el default de la config', () => {
    const payload = buildS4BusinessPartnerCreatePayload({
      mappedCompany: {
        BusinessPartnerFullName: 'ACME',
        'to_Customer.to_CustomerSalesArea.Currency': 'DOP',
      },
      creationConfig: CREATION_CONFIG,
      salesArea: SALES_AREA,
    });

    expect(payload.to_Customer.to_CustomerSalesArea[0].Currency).toBe('DOP');
  });

  it('el default de la config rellena el campo del área de ventas que la empresa no trae', () => {
    const payload = buildS4BusinessPartnerCreatePayload({
      mappedCompany: { BusinessPartnerFullName: 'ACME' },
      creationConfig: CREATION_CONFIG,
      salesArea: SALES_AREA,
    });

    expect(payload.to_Customer.to_CustomerSalesArea[0].Currency).toBe('GTQ');
  });

  it('el área de ventas del documento gana sobre la mapeada desde la empresa', () => {
    const payload = buildS4BusinessPartnerCreatePayload({
      mappedCompany: {
        BusinessPartnerFullName: 'ACME',
        'to_Customer.to_CustomerSalesArea.SalesOrganization': 'OTRA',
      },
      creationConfig: CREATION_CONFIG,
      salesArea: SALES_AREA,
    });

    expect(payload.to_Customer.to_CustomerSalesArea[0].SalesOrganization).toBe('MQGT');
  });

  it('omite to_BusinessPartnerRole cuando la config no declara roles', () => {
    const payload = buildS4BusinessPartnerCreatePayload({
      mappedCompany: { BusinessPartnerFullName: 'ACME' },
      creationConfig: { ...CREATION_CONFIG, defaults: { ...CREATION_CONFIG.defaults, BusinessPartnerRole: [] } },
      salesArea: SALES_AREA,
    });

    expect(payload).not.toHaveProperty('to_BusinessPartnerRole');
  });

  it('omite to_CustomerCompany cuando la config no trae sociedad', () => {
    const payload = buildS4BusinessPartnerCreatePayload({
      mappedCompany: { BusinessPartnerFullName: 'ACME' },
      creationConfig: { ...CREATION_CONFIG, defaults: { ...CREATION_CONFIG.defaults, CustomerCompany: {} } },
      salesArea: SALES_AREA,
    });

    expect(payload.to_Customer).not.toHaveProperty('to_CustomerCompany');
  });

  it('tira permanente cuando no hay nombre para el cliente', () => {
    expect(() => buildS4BusinessPartnerCreatePayload({
      mappedCompany: { 'to_Customer.BPTaxLongNumber': '1234567-8' },
      creationConfig: CREATION_CONFIG,
      salesArea: SALES_AREA,
    })).toThrow(/nombre/i);
  });

  // Si salesArea llega incompleto, las claves faltantes quedan `undefined` dentro de
  // to_CustomerSalesArea[0] y JSON.stringify las descarta en silencio: el cliente se crearía
  // fuera del área de ventas del documento, violando la regla 3 del diseño. Fallar temprano y
  // nombrando el campo evita ese hueco.
  it('tira permanente cuando falta salesOrganization en salesArea', () => {
    expect(() => buildS4BusinessPartnerCreatePayload({
      mappedCompany: { BusinessPartnerFullName: 'ACME' },
      creationConfig: CREATION_CONFIG,
      salesArea: { distributionChannel: '01', division: '00' },
    })).toThrow(/SalesOrganization/);
  });

  it('tira permanente cuando falta distributionChannel en salesArea', () => {
    expect(() => buildS4BusinessPartnerCreatePayload({
      mappedCompany: { BusinessPartnerFullName: 'ACME' },
      creationConfig: CREATION_CONFIG,
      salesArea: { salesOrganization: 'MQGT', division: '00' },
    })).toThrow(/DistributionChannel/);
  });

  it('tira permanente cuando falta division en salesArea', () => {
    expect(() => buildS4BusinessPartnerCreatePayload({
      mappedCompany: { BusinessPartnerFullName: 'ACME' },
      creationConfig: CREATION_CONFIG,
      salesArea: { salesOrganization: 'MQGT', distributionChannel: '01' },
    })).toThrow(/Division/);
  });

  it('tira permanente y nombra los tres campos cuando salesArea llega vacío', () => {
    expect(() => buildS4BusinessPartnerCreatePayload({
      mappedCompany: { BusinessPartnerFullName: 'ACME' },
      creationConfig: CREATION_CONFIG,
      salesArea: {},
    })).toThrow(/SalesOrganization, DistributionChannel, Division/);
  });

  describe('person mode', () => {
    const personBuild = (mappedCompany, overrides = {}) => buildS4BusinessPartnerCreatePayload({
      mappedCompany,
      creationConfig: CREATION_CONFIG,
      salesArea: SALES_AREA,
      category: 'person',
      ...overrides,
    });

    it('builds a category 1 partner with FirstName/LastName and no organization name', () => {
      const payload = personBuild({
        FirstName: 'Maria',
        LastName: 'Lopez',
        'to_BusinessPartnerAddress.Country': 'GT',
        'to_Customer.BPTaxLongNumber': '1234567-8',
      });

      expect(payload).toEqual({
        BusinessPartnerCategory: '1',
        BusinessPartnerGrouping: 'ZC01',
        FirstName: 'Maria',
        LastName: 'Lopez',
        to_BusinessPartnerRole: [
          { BusinessPartnerRole: 'FLCU00' },
          { BusinessPartnerRole: 'FLCU01' },
        ],
        to_BusinessPartnerAddress: [{ Country: 'GT' }],
        to_Customer: {
          CustomerAccountGroup: 'ZC01',
          BPTaxLongNumber: '1234567-8',
          to_CustomerCompany: [{ CompanyCode: '1000', ReconciliationAccount: '0012100000' }],
          to_CustomerSalesArea: [{
            Currency: 'GTQ',
            PriceListType: 'ZC',
            SalesOrganization: 'MQGT',
            DistributionChannel: '01',
            Division: '00',
          }],
        },
      });
      expect(payload).not.toHaveProperty('OrganizationBPName1');
    });

    it('forces category 1 even when the defaults declare the organization category', () => {
      const payload = personBuild({ FirstName: 'Maria', LastName: 'Lopez', BusinessPartnerCategory: '2' });

      expect(payload.BusinessPartnerCategory).toBe('1');
    });

    it('splits a mapped full name: first word is FirstName, the rest is LastName', () => {
      const payload = personBuild({ BusinessPartnerFullName: 'Maria de la Cruz' });

      expect(payload.FirstName).toBe('Maria');
      expect(payload.LastName).toBe('de la Cruz');
      expect(payload).not.toHaveProperty('BusinessPartnerFullName');
      expect(payload).not.toHaveProperty('OrganizationBPName1');
    });

    it('puts a single-word full name in LastName only', () => {
      const payload = personBuild({ OrganizationBPName1: 'Madonna' });

      expect(payload.LastName).toBe('Madonna');
      expect(payload).not.toHaveProperty('FirstName');
      expect(payload).not.toHaveProperty('OrganizationBPName1');
    });

    it('prefers mapped FirstName/LastName over a mapped full name', () => {
      const payload = personBuild({
        FirstName: 'Ana',
        LastName: 'Perez',
        BusinessPartnerFullName: 'Otro Nombre Completo',
      });

      expect(payload.FirstName).toBe('Ana');
      expect(payload.LastName).toBe('Perez');
    });

    it('accepts only a LastName', () => {
      const payload = personBuild({ LastName: 'Perez' });

      expect(payload.LastName).toBe('Perez');
      expect(payload).not.toHaveProperty('FirstName');
    });

    it('throws a permanent error when neither FirstName nor LastName can be derived', () => {
      expect(() => personBuild({ 'to_Customer.BPTaxLongNumber': '1234567-8' })).toThrow(
        /FirstName|LastName/
      );
    });

    it('uses personDefaults when the creation config provides them', () => {
      const payload = personBuild(
        { FirstName: 'Ana', LastName: 'Perez' },
        {
          creationConfig: {
            ...CREATION_CONFIG,
            personDefaults: {
              BusinessPartner: { BusinessPartnerGrouping: 'ZP01' },
              BusinessPartnerRole: ['FLCU01'],
              Customer: { CustomerAccountGroup: 'ZP01' },
              CustomerCompany: {},
              CustomerSalesArea: { Currency: 'USD' },
            },
          },
        }
      );

      expect(payload.BusinessPartnerGrouping).toBe('ZP01');
      expect(payload.to_BusinessPartnerRole).toEqual([{ BusinessPartnerRole: 'FLCU01' }]);
      expect(payload.to_Customer.CustomerAccountGroup).toBe('ZP01');
      expect(payload.to_Customer).not.toHaveProperty('to_CustomerCompany');
      expect(payload.to_Customer.to_CustomerSalesArea[0].Currency).toBe('USD');
    });

    it('still requires a complete sales area', () => {
      expect(() => personBuild({ FirstName: 'Ana' }, { salesArea: {} })).toThrow(/SalesOrganization/);
    });
  });

  describe('distribution channel overlay', () => {
    const overlay = (grouping, account, assignmentGroup) => ({
      BusinessPartner: { BusinessPartnerGrouping: grouping },
      CustomerCompany: { ReconciliationAccount: account },
      CustomerSalesArea: { CustomerAccountAssignmentGroup: assignmentGroup },
    });
    const CHANNEL_CONFIG = {
      defaults: {
        BusinessPartner: { BusinessPartnerCategory: '2', BusinessPartnerGrouping: 'ZC01' },
        Customer: { CustomerAccountGroup: 'ZC01' },
        CustomerSalesArea: { Currency: 'GTQ' },
      },
      byDistributionChannel: {
        '01': overlay('ZC01', '12100001', '01'),
        '02': overlay('ZC02', '12100002', '02'),
        '03': overlay('ZC03', '12100003', '01'),
      },
    };
    const build = (channel, mappedCompany = {}, extra = {}) => buildS4BusinessPartnerCreatePayload({
      mappedCompany: { BusinessPartnerFullName: 'ACME S.A.', ...mappedCompany },
      creationConfig: CHANNEL_CONFIG,
      salesArea: { ...SALES_AREA, distributionChannel: channel },
      ...extra,
    });

    it.each([
      ['01', 'ZC01', '12100001', '01'],
      ['02', 'ZC02', '12100002', '02'],
      ['03', 'ZC03', '12100003', '01'],
    ])('applies the channel %s row to the payload', (channel, grouping, account, assignmentGroup) => {
      const payload = build(channel, { 'to_Customer.to_CustomerCompany.CompanyCode': '1000' });

      expect(payload.BusinessPartnerGrouping).toBe(grouping);
      expect(payload.to_Customer.to_CustomerCompany).toEqual([
        { CompanyCode: '1000', ReconciliationAccount: account },
      ]);
      expect(payload.to_Customer.to_CustomerSalesArea[0]).toMatchObject({
        Currency: 'GTQ',
        DistributionChannel: channel,
        CustomerAccountAssignmentGroup: assignmentGroup,
      });
    });

    it('keeps the mapped CompanyCode when the overlay carries the reconciliation account', () => {
      const payload = build('02', { 'to_Customer.to_CustomerCompany.CompanyCode': '2000' });

      expect(payload.to_Customer.to_CustomerCompany[0].CompanyCode).toBe('2000');
    });

    it('creates the company entry from the overlay when nothing was mapped', () => {
      const payload = build('01');

      expect(payload.to_Customer.to_CustomerCompany).toEqual([{ ReconciliationAccount: '12100001' }]);
    });

    it('wins over a mapped value in the company entry and the sales area', () => {
      const payload = build('02', {
        'to_Customer.to_CustomerCompany.ReconciliationAccount': '99999999',
        'to_Customer.to_CustomerSalesArea.CustomerAccountAssignmentGroup': '07',
        BusinessPartnerGrouping: 'ZZZZ',
      });

      expect(payload.to_Customer.to_CustomerCompany[0].ReconciliationAccount).toBe('12100002');
      expect(payload.to_Customer.to_CustomerSalesArea[0].CustomerAccountAssignmentGroup).toBe('02');
      expect(payload.BusinessPartnerGrouping).toBe('ZC02');
    });

    it('wins over the defaults', () => {
      const payload = build('02');

      expect(payload.BusinessPartnerCategory).toBe('2');
      expect(payload.BusinessPartnerGrouping).toBe('ZC02');
    });

    it('merges into the defaults company entry without dropping its other fields', () => {
      const payload = build('02', {}, {
        creationConfig: {
          ...CHANNEL_CONFIG,
          defaults: { ...CHANNEL_CONFIG.defaults, CustomerCompany: { CompanyCode: '1000' } },
        },
      });

      expect(payload.to_Customer.to_CustomerCompany).toEqual([
        { CompanyCode: '1000', ReconciliationAccount: '12100002' },
      ]);
    });

    it('applies to person partners too', () => {
      const payload = build('02', { FirstName: 'Ana', LastName: 'Perez' }, { category: 'person' });

      expect(payload.BusinessPartnerGrouping).toBe('ZC02');
      expect(payload.to_Customer.to_CustomerSalesArea[0].CustomerAccountAssignmentGroup).toBe('02');
    });

    it('leaves the payload as today and warns when the channel is not in the table', () => {
      const logger = { warn: jest.fn() };
      const withTable = build('09', { 'to_Customer.to_CustomerCompany.CompanyCode': '1000' }, { logger });
      const withoutTable = buildS4BusinessPartnerCreatePayload({
        mappedCompany: {
          BusinessPartnerFullName: 'ACME S.A.',
          'to_Customer.to_CustomerCompany.CompanyCode': '1000',
        },
        creationConfig: { defaults: CHANNEL_CONFIG.defaults },
        salesArea: { ...SALES_AREA, distributionChannel: '09' },
      });

      expect(withTable).toEqual(withoutTable);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ distributionChannel: '09' }));
    });

    it('does not warn when the tenant has no channel table at all', () => {
      const logger = { warn: jest.fn() };

      buildS4BusinessPartnerCreatePayload({
        mappedCompany: { BusinessPartnerFullName: 'ACME S.A.' },
        creationConfig: { defaults: CHANNEL_CONFIG.defaults, byDistributionChannel: {} },
        salesArea: SALES_AREA,
        logger,
      });

      expect(logger.warn).not.toHaveBeenCalled();
    });
  });
});
