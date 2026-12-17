import {
  S4SalesDocumentConfigRepository,
  S4_BUSINESS_PARTNER_CREATION_CONFIG_KEY,
  S4_SALES_DOCUMENT_CONFIG_KEY,
} from '../../../src/infrastructure/config/S4SalesDocumentConfigRepository.js';

function buildTenantModels(documentsByKey) {
  return {
    Configuration: {
      findOne: ({ key }) => ({ lean: async () => (documentsByKey[key] ?? null) }),
    },
  };
}

describe('S4SalesDocumentConfigRepository', () => {
  const repository = new S4SalesDocumentConfigRepository();

  it('lee la config de documento de venta', async () => {
    const tenantModels = buildTenantModels({
      [S4_SALES_DOCUMENT_CONFIG_KEY]: {
        value: {
          quotationType: 'ZPQD',
          salesOrganization: 'MQGT',
          distributionChannel: '01',
          division: '00',
          salesPersonPartnerFunction: 'VE',
          priceConditionType: null,
        },
      },
    });

    await expect(repository.getSalesDocumentConfig({ tenantModels })).resolves.toEqual({
      quotationType: 'ZPQD',
      salesOrganization: 'MQGT',
      distributionChannel: '01',
      division: '00',
      salesPersonPartnerFunction: 'VE',
      priceConditionType: null,
      editableHeaderFields: [],
    });
  });

  // Un tenant sin la llave tiene que recibir todo en null, no undefined ni {}: el builder
  // distingue "no configurado" de "configurado vacío" para decidir si tira o si omite.
  it('devuelve todo en null cuando la llave no existe', async () => {
    await expect(
      repository.getSalesDocumentConfig({ tenantModels: buildTenantModels({}) })
    ).resolves.toEqual({
      quotationType: null,
      salesOrganization: null,
      distributionChannel: null,
      division: null,
      salesPersonPartnerFunction: null,
      priceConditionType: null,
      editableHeaderFields: [],
    });
  });

  describe('editableHeaderFields', () => {
    const read = (editableHeaderFields) => repository.getSalesDocumentConfig({
      tenantModels: buildTenantModels({
        [S4_SALES_DOCUMENT_CONFIG_KEY]: { value: { quotationType: 'ZPQD', editableHeaderFields } },
      }),
    });

    it('keeps the configured names, trimmed, dropping blanks and non-strings', async () => {
      const config = await read([' IncotermsClassification ', '', '  ', 5, null, 'CustomerPaymentTerms']);
      expect(config.editableHeaderFields).toEqual(['IncotermsClassification', 'CustomerPaymentTerms']);
    });

    it('defaults to an empty list when absent or malformed', async () => {
      expect((await read(undefined)).editableHeaderFields).toEqual([]);
      expect((await read('IncotermsClassification')).editableHeaderFields).toEqual([]);
    });
  });

  describe('freightCondition', () => {
    const read = (freightCondition) => repository.getSalesDocumentConfig({
      tenantModels: buildTenantModels({
        [S4_SALES_DOCUMENT_CONFIG_KEY]: { value: { quotationType: 'ZPQD', freightCondition } },
      }),
    });

    it('keeps a valid block, trimmed, with optional currencyField', async () => {
      const config = await read({ conditionType: ' FRGT ', dealField: ' freight_amount ', currencyField: ' deal_currency_code ' });
      expect(config.freightCondition).toEqual({
        conditionType: 'FRGT',
        dealField: 'freight_amount',
        currencyField: 'deal_currency_code',
      });
    });

    it('omits currencyField when absent or blank', async () => {
      const config = await read({ conditionType: 'FRGT', dealField: 'freight_amount', currencyField: '  ' });
      expect(config.freightCondition).toEqual({ conditionType: 'FRGT', dealField: 'freight_amount' });
    });

    it.each([
      [{ conditionType: 'FRGT' }],
      [{ dealField: 'freight_amount' }],
      [{ conditionType: ' ', dealField: 'freight_amount' }],
      [{ conditionType: 'FRGT', dealField: null }],
      ['FRGT'],
      [[]],
      [null],
      [undefined],
    ])('drops an invalid or absent block %j', async (value) => {
      const config = await read(value);
      expect(config.freightCondition).toBeUndefined();
      expect(Object.hasOwn(config, 'freightCondition')).toBe(false);
    });
  });

  it('normaliza cadenas vacías y valores no string a null', async () => {
    const tenantModels = buildTenantModels({
      [S4_SALES_DOCUMENT_CONFIG_KEY]: {
        value: { quotationType: '  ', salesOrganization: 42, division: ' 00 ' },
      },
    });

    const config = await repository.getSalesDocumentConfig({ tenantModels });
    expect(config.quotationType).toBeNull();
    expect(config.salesOrganization).toBe('42');
    expect(config.division).toBe('00');
  });

  it('lee la config de creación de cliente con sus defaults por sub-entidad', async () => {
    const tenantModels = buildTenantModels({
      [S4_BUSINESS_PARTNER_CREATION_CONFIG_KEY]: {
        value: {
          findFallbackField: 'to_Customer.BPTaxLongNumber',
          defaults: {
            BusinessPartner: { BusinessPartnerCategory: '2', BusinessPartnerGrouping: 'ZC01' },
            BusinessPartnerRole: ['FLCU00', 'FLCU01'],
            Customer: { CustomerAccountGroup: 'ZC01' },
            CustomerCompany: { CompanyCode: '1000', ReconciliationAccount: '0012100000' },
            CustomerSalesArea: { Currency: 'GTQ', PriceListType: 'ZC' },
          },
        },
      },
    });

    await expect(repository.getBusinessPartnerCreationConfig({ tenantModels })).resolves.toEqual({
      findFallbackField: 'to_Customer.BPTaxLongNumber',
      defaults: {
        BusinessPartner: { BusinessPartnerCategory: '2', BusinessPartnerGrouping: 'ZC01' },
        BusinessPartnerRole: ['FLCU00', 'FLCU01'],
        Customer: { CustomerAccountGroup: 'ZC01' },
        CustomerCompany: { CompanyCode: '1000', ReconciliationAccount: '0012100000' },
        CustomerSalesArea: { Currency: 'GTQ', PriceListType: 'ZC' },
      },
      personDefaults: {
        BusinessPartner: { BusinessPartnerCategory: '2', BusinessPartnerGrouping: 'ZC01' },
        BusinessPartnerRole: ['FLCU00', 'FLCU01'],
        Customer: { CustomerAccountGroup: 'ZC01' },
        CustomerCompany: { CompanyCode: '1000', ReconciliationAccount: '0012100000' },
        CustomerSalesArea: { Currency: 'GTQ', PriceListType: 'ZC' },
      },
      byDistributionChannel: {},
      bySalesOrganization: {},
      uppercaseOrganizationName: false,
      extendExisting: {
        enabled: false,
        companyFields: ['ReconciliationAccount', 'PaymentTerms'],
        salesAreaFields: ['Currency', 'SupplyingPlant', 'ShippingCondition', 'CustomerPaymentTerms', 'SalesGroup', 'CustomerAccountAssignmentGroup', 'CustomerPricingProcedure'],
      },
    });
  });

  it('applies personDefaults per sub-key and falls back to the company defaults for the rest', async () => {
    const tenantModels = buildTenantModels({
      [S4_BUSINESS_PARTNER_CREATION_CONFIG_KEY]: {
        value: {
          defaults: {
            BusinessPartner: { BusinessPartnerGrouping: 'ZC01' },
            BusinessPartnerRole: ['FLCU00', 'FLCU01'],
            Customer: { CustomerAccountGroup: 'ZC01' },
            CustomerCompany: { CompanyCode: '1000' },
            CustomerSalesArea: { Currency: 'GTQ' },
          },
          personDefaults: {
            BusinessPartner: { BusinessPartnerGrouping: 'ZP01' },
            BusinessPartnerRole: ['FLCU01'],
            CustomerCompany: {},
          },
        },
      },
    });

    const config = await repository.getBusinessPartnerCreationConfig({ tenantModels });

    expect(config.personDefaults).toEqual({
      BusinessPartner: { BusinessPartnerGrouping: 'ZP01' },
      BusinessPartnerRole: ['FLCU01'],
      Customer: { CustomerAccountGroup: 'ZC01' },
      CustomerCompany: {},
      CustomerSalesArea: { Currency: 'GTQ' },
    });
    expect(config.defaults.BusinessPartner).toEqual({ BusinessPartnerGrouping: 'ZC01' });
  });

  it('does not share object references between defaults and the fallback personDefaults', async () => {
    const tenantModels = buildTenantModels({
      [S4_BUSINESS_PARTNER_CREATION_CONFIG_KEY]: {
        value: { defaults: { Customer: { CustomerAccountGroup: 'ZC01' } } },
      },
    });

    const config = await repository.getBusinessPartnerCreationConfig({ tenantModels });
    config.personDefaults.Customer.CustomerAccountGroup = 'CHANGED';

    expect(config.defaults.Customer.CustomerAccountGroup).toBe('ZC01');
  });

  it('devuelve defaults vacíos cuando la llave de creación no existe', async () => {
    await expect(
      repository.getBusinessPartnerCreationConfig({ tenantModels: buildTenantModels({}) })
    ).resolves.toEqual({
      findFallbackField: null,
      defaults: {
        BusinessPartner: {},
        BusinessPartnerRole: [],
        Customer: {},
        CustomerCompany: {},
        CustomerSalesArea: {},
      },
      personDefaults: {
        BusinessPartner: {},
        BusinessPartnerRole: [],
        Customer: {},
        CustomerCompany: {},
        CustomerSalesArea: {},
      },
      byDistributionChannel: {},
      bySalesOrganization: {},
      uppercaseOrganizationName: false,
      extendExisting: {
        enabled: false,
        companyFields: ['ReconciliationAccount', 'PaymentTerms'],
        salesAreaFields: ['Currency', 'SupplyingPlant', 'ShippingCondition', 'CustomerPaymentTerms', 'SalesGroup', 'CustomerAccountAssignmentGroup', 'CustomerPricingProcedure'],
      },
    });
  });

  // Misma conducta que BusinessPartnerCreationConfigRepository: una config ilegible significa
  // "usá los defaults", nunca tumbar el webhook.
  it('no lanza cuando la lectura revienta (getSalesDocumentConfig)', async () => {
    const tenantModels = {
      Configuration: { findOne: () => { throw new Error('mongo caído'); } },
    };

    const config = await repository.getSalesDocumentConfig({ tenantModels });
    expect(config).toEqual({
      quotationType: null,
      salesOrganization: null,
      distributionChannel: null,
      division: null,
      salesPersonPartnerFunction: null,
      priceConditionType: null,
      editableHeaderFields: [],
    });
  });

  // Cobertura del catch de getBusinessPartnerCreationConfig: idem, una lectura que falla
  // debe devolver la forma completa de defaults, nunca relanzar.
  it('no lanza cuando la lectura revienta (getBusinessPartnerCreationConfig)', async () => {
    const tenantModels = {
      Configuration: { findOne: () => { throw new Error('mongo caído'); } },
    };

    const config = await repository.getBusinessPartnerCreationConfig({ tenantModels });
    expect(config).toEqual({
      findFallbackField: null,
      defaults: {
        BusinessPartner: {},
        BusinessPartnerRole: [],
        Customer: {},
        CustomerCompany: {},
        CustomerSalesArea: {},
      },
      personDefaults: {
        BusinessPartner: {},
        BusinessPartnerRole: [],
        Customer: {},
        CustomerCompany: {},
        CustomerSalesArea: {},
      },
      byDistributionChannel: {},
      bySalesOrganization: {},
      uppercaseOrganizationName: false,
      extendExisting: {
        enabled: false,
        companyFields: ['ReconciliationAccount', 'PaymentTerms'],
        salesAreaFields: ['Currency', 'SupplyingPlant', 'ShippingCondition', 'CustomerPaymentTerms', 'SalesGroup', 'CustomerAccountAssignmentGroup', 'CustomerPricingProcedure'],
      },
    });
  });

  describe('byDistributionChannel', () => {
    const readConfig = (value) => repository.getBusinessPartnerCreationConfig({
      tenantModels: buildTenantModels({ [S4_BUSINESS_PARTNER_CREATION_CONFIG_KEY]: { value } }),
    });

    it('normalizes each channel overlay with the same sub-keys as defaults', async () => {
      const config = await readConfig({
        byDistributionChannel: {
          '01': {
            BusinessPartner: { BusinessPartnerGrouping: 'ZC01' },
            CustomerCompany: { ReconciliationAccount: '12100001' },
            CustomerSalesArea: { CustomerAccountAssignmentGroup: '01' },
          },
          '02': { BusinessPartner: { BusinessPartnerGrouping: 'ZC02' } },
        },
      });

      expect(config.byDistributionChannel).toEqual({
        '01': {
          BusinessPartner: { BusinessPartnerGrouping: 'ZC01' },
          BusinessPartnerRole: [],
          Customer: {},
          CustomerCompany: { ReconciliationAccount: '12100001' },
          CustomerSalesArea: { CustomerAccountAssignmentGroup: '01' },
        },
        '02': {
          BusinessPartner: { BusinessPartnerGrouping: 'ZC02' },
          BusinessPartnerRole: [],
          Customer: {},
          CustomerCompany: {},
          CustomerSalesArea: {},
        },
      });
    });

    it('treats an absent or malformed table as empty', async () => {
      await expect(readConfig({ defaults: {} })).resolves.toHaveProperty('byDistributionChannel', {});
      await expect(readConfig({ byDistributionChannel: 'oops' })).resolves.toHaveProperty('byDistributionChannel', {});
      await expect(readConfig({ byDistributionChannel: ['01'] })).resolves.toHaveProperty('byDistributionChannel', {});
    });

    it('drops channels whose overlay is not a plain object', async () => {
      const config = await readConfig({
        byDistributionChannel: { '01': 'ZC01', '02': null, '03': { BusinessPartner: { BusinessPartnerGrouping: 'ZC03' } } },
      });

      expect(Object.keys(config.byDistributionChannel)).toEqual(['03']);
    });
  });

  describe('uppercaseOrganizationName', () => {
    const readConfig = (value) => repository.getBusinessPartnerCreationConfig({
      tenantModels: buildTenantModels({ [S4_BUSINESS_PARTNER_CREATION_CONFIG_KEY]: { value } }),
    });

    it('reads a literal boolean true', async () => {
      await expect(readConfig({ uppercaseOrganizationName: true }))
        .resolves.toHaveProperty('uppercaseOrganizationName', true);
    });

    it('defaults to false when the key is absent', async () => {
      await expect(readConfig({ defaults: {} }))
        .resolves.toHaveProperty('uppercaseOrganizationName', false);
    });

    it.each([['true'], [1], ['yes'], [null], [{}]])('normalizes %p to false', async (value) => {
      await expect(readConfig({ uppercaseOrganizationName: value }))
        .resolves.toHaveProperty('uppercaseOrganizationName', false);
    });
  });

  describe('extendExisting', () => {
    const readConfig = (value) => repository.getBusinessPartnerCreationConfig({
      tenantModels: buildTenantModels({ [S4_BUSINESS_PARTNER_CREATION_CONFIG_KEY]: { value } }),
    });
    const DISABLED = {
      enabled: false,
      companyFields: ['ReconciliationAccount', 'PaymentTerms'],
      salesAreaFields: ['Currency', 'SupplyingPlant', 'ShippingCondition', 'CustomerPaymentTerms', 'SalesGroup', 'CustomerAccountAssignmentGroup', 'CustomerPricingProcedure'],
    };

    it('is disabled when the block is absent', async () => {
      await expect(readConfig({ defaults: {} })).resolves.toHaveProperty('extendExisting', DISABLED);
    });

    it('is disabled when there is no stored configuration at all', async () => {
      const config = await repository.getBusinessPartnerCreationConfig({ tenantModels: buildTenantModels({}) });
      expect(config.extendExisting).toEqual(DISABLED);
    });

    it('enables with the default field lists when only enabled is given', async () => {
      await expect(readConfig({ extendExisting: { enabled: true } })).resolves.toHaveProperty(
        'extendExisting',
        { ...DISABLED, enabled: true }
      );
    });

    it.each([['true'], [1], [null], [{}]])('keeps %p disabled (only literal true opts in)', async (enabled) => {
      const config = await readConfig({ extendExisting: { enabled } });
      expect(config.extendExisting.enabled).toBe(false);
    });

    it.each([['oops'], [['x']], [null], [7]])('ignores a non-object block %p', async (block) => {
      const config = await readConfig({ extendExisting: block });
      expect(config.extendExisting).toEqual(DISABLED);
    });

    it('uses configured field lists, dropping junk entries', async () => {
      const config = await readConfig({
        extendExisting: {
          enabled: true,
          companyFields: ['PaymentTerms', '', 5, null, ' ReconciliationAccount '],
          salesAreaFields: ['Incoterms'],
        },
      });
      expect(config.extendExisting).toEqual({
        enabled: true,
        companyFields: ['PaymentTerms', 'ReconciliationAccount'],
        salesAreaFields: ['Incoterms'],
      });
    });

    it('falls back to the default lists when a list is empty or not an array', async () => {
      const config = await readConfig({
        extendExisting: { enabled: true, companyFields: [], salesAreaFields: 'PaymentTerms' },
      });
      expect(config.extendExisting.companyFields).toEqual(DISABLED.companyFields);
      expect(config.extendExisting.salesAreaFields).toEqual(DISABLED.salesAreaFields);
    });
  });

  describe('bySalesOrganization', () => {
    const readConfig = (value) => repository.getBusinessPartnerCreationConfig({
      tenantModels: buildTenantModels({ [S4_BUSINESS_PARTNER_CREATION_CONFIG_KEY]: { value } }),
    });

    it('normalizes each organization overlay with the same sub-keys as defaults', async () => {
      const config = await readConfig({
        bySalesOrganization: {
          ORGA: { CustomerSalesArea: { SalesOffice: 'OFA1' } },
        },
      });

      expect(config.bySalesOrganization).toEqual({
        ORGA: {
          BusinessPartner: {},
          BusinessPartnerRole: [],
          Customer: {},
          CustomerCompany: {},
          CustomerSalesArea: { SalesOffice: 'OFA1' },
        },
      });
    });

    it('treats an absent or malformed table as empty', async () => {
      await expect(readConfig({ defaults: {} })).resolves.toHaveProperty('bySalesOrganization', {});
      await expect(readConfig({ bySalesOrganization: 'oops' })).resolves.toHaveProperty('bySalesOrganization', {});
      await expect(readConfig({ bySalesOrganization: ['ORGA'] })).resolves.toHaveProperty('bySalesOrganization', {});
    });

    it('drops organizations whose overlay is not a plain object', async () => {
      const config = await readConfig({
        bySalesOrganization: { ORGA: 'x', ORGB: null, ORGC: { Customer: { CustomerAccountGroup: 'G' } } },
      });

      expect(Object.keys(config.bySalesOrganization)).toEqual(['ORGC']);
    });
  });
});
