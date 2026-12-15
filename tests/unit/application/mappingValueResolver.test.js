import {
  buildMappedProperties,
  hasMappedValue,
  normalizeHubspotPhone,
  normalizeSapBoolean,
  resolveValueByPath,
} from '../../../src/application/services/mappingValueResolver.service.js';

// The real shape after the OData normalizer flattens {results:[...]}.
function businessPartner(taxRows, customer = {}) {
  return {
    BusinessPartner: '100051',
    to_Customer: customer,
    to_BusinessPartnerTax: taxRows,
  };
}

const CEDULA_CHAIN = [
  { _id: 1, sourceField: 'to_Customer.TaxNumber1', targetField: 'cedula', isActive: true },
  { _id: 2, sourceField: 'to_BusinessPartnerTax.BPTaxLongNumber', targetField: 'cedula', isActive: true },
];

describe('hasMappedValue', () => {
  it('treats null, undefined and blank strings as absent', () => {
    expect(hasMappedValue(null)).toBe(false);
    expect(hasMappedValue(undefined)).toBe(false);
    expect(hasMappedValue('')).toBe(false);
    expect(hasMappedValue('   ')).toBe(false);
  });

  it('treats zero and false as real values', () => {
    // A tax number of "0" or a boolean flag is data, not a gap.
    expect(hasMappedValue(0)).toBe(true);
    expect(hasMappedValue(false)).toBe(true);
    expect(hasMappedValue('EXPORT')).toBe(true);
  });
});

describe('resolveValueByPath', () => {
  it('keeps the legacy first-element behaviour when scanning is off', () => {
    const record = businessPartner([
      { BPTaxType: 'CR4', BPTaxNumber: '', BPTaxLongNumber: '' },
      { BPTaxType: 'DO5', BPTaxNumber: '', BPTaxLongNumber: '0043402266' },
    ]);

    expect(resolveValueByPath(record, 'to_BusinessPartnerTax.BPTaxLongNumber')).toBe('');
  });

  it('scans past empty collection rows when scanning is on', () => {
    const record = businessPartner([
      { BPTaxType: 'CR4', BPTaxNumber: '', BPTaxLongNumber: '' },
      { BPTaxType: 'DO5', BPTaxNumber: '', BPTaxLongNumber: '0043402266' },
    ]);

    expect(resolveValueByPath(record, 'to_BusinessPartnerTax.BPTaxLongNumber', { scanCollections: true }))
      .toBe('0043402266');
  });

  it('honours the configured collection priority over arrival order', () => {
    // Gateway does not guarantee row order, so two rows that both carry a value
    // must be decided by configuration, not by luck.
    const record = businessPartner([
      { BPTaxType: 'DO5', BPTaxNumber: '', BPTaxLongNumber: 'EXPORT' },
      { BPTaxType: 'GT1', BPTaxNumber: '', BPTaxLongNumber: 'GT-999' },
    ]);

    const value = resolveValueByPath(record, 'to_BusinessPartnerTax.BPTaxLongNumber', {
      scanCollections: true,
      collectionPriority: { to_BusinessPartnerTax: { field: 'BPTaxType', order: ['GT1', 'DO5'] } },
    });

    expect(value).toBe('GT-999');
  });

  it('puts types missing from the priority list last, keeping their relative order', () => {
    const record = businessPartner([
      { BPTaxType: 'ZZ1', BPTaxLongNumber: 'unknown-first' },
      { BPTaxType: 'ZZ2', BPTaxLongNumber: 'unknown-second' },
      { BPTaxType: 'DO5', BPTaxLongNumber: 'listed' },
    ]);

    const value = resolveValueByPath(record, 'to_BusinessPartnerTax.BPTaxLongNumber', {
      scanCollections: true,
      collectionPriority: { to_BusinessPartnerTax: { field: 'BPTaxType', order: ['DO5'] } },
    });

    expect(value).toBe('listed');
  });

  it('falls back to the first row when no row carries a value', () => {
    const record = businessPartner([{ BPTaxType: 'DO1', BPTaxLongNumber: '' }]);

    expect(resolveValueByPath(record, 'to_BusinessPartnerTax.BPTaxLongNumber', { scanCollections: true }))
      .toBe('');
  });

  it('returns null for a path that does not exist', () => {
    // to_Customer.BPTaxLongNumber is exactly this case: A_Customer has no such
    // field, and Gateway 404s if it is named in a $select.
    expect(resolveValueByPath(businessPartner([], { TaxNumber1: '102013209' }), 'to_Customer.BPTaxLongNumber'))
      .toBeNull();
  });

  it('returns null for an empty or missing source field', () => {
    expect(resolveValueByPath({}, '')).toBeNull();
    expect(resolveValueByPath({}, null)).toBeNull();
    expect(resolveValueByPath({}, '  .  ')).toBeNull();
  });
});

describe('buildMappedProperties', () => {
  it('lets the last mapping win when the chain is disabled', () => {
    // Today's behaviour, reproduced: a second cedula row nulls out a good value.
    const record = businessPartner(
      [{ BPTaxType: 'DO1', BPTaxNumber: '102013209', BPTaxLongNumber: '' }],
      { TaxNumber1: '102013209' }
    );

    const properties = buildMappedProperties({
      input: record,
      mappings: [
        { sourceField: 'to_Customer.TaxNumber1', targetField: 'cedula', isActive: true },
        { sourceField: 'to_Customer.BPTaxLongNumber', targetField: 'cedula', isActive: true },
      ],
    });

    expect(properties.cedula).toBeNull();
  });

  it('takes the first mapping that yields a value when the chain is enabled', () => {
    const record = businessPartner(
      [{ BPTaxType: 'DO1', BPTaxNumber: '102013209', BPTaxLongNumber: '' }],
      { TaxNumber1: '102013209' }
    );

    const properties = buildMappedProperties({
      input: record,
      mappings: CEDULA_CHAIN,
      fallbackConfig: { enabled: true },
    });

    expect(properties.cedula).toBe('102013209');
  });

  it('falls through to the next mapping when the first resolves blank', () => {
    // The foreign-customer case: TaxNumber1 is "" and the value lives in the
    // long number of the tax collection.
    const record = businessPartner(
      [{ BPTaxType: 'DO5', BPTaxNumber: '', BPTaxLongNumber: '0043402266' }],
      { TaxNumber1: '' }
    );

    const properties = buildMappedProperties({
      input: record,
      mappings: CEDULA_CHAIN,
      fallbackConfig: { enabled: true },
    });

    expect(properties.cedula).toBe('0043402266');
  });

  it('never lets a later mapping blank out a value already found', () => {
    const record = businessPartner([], { TaxNumber1: '102013209' });

    const properties = buildMappedProperties({
      input: record,
      mappings: CEDULA_CHAIN,
      fallbackConfig: { enabled: true },
    });

    expect(properties.cedula).toBe('102013209');
  });

  it('skips inactive mappings in the chain', () => {
    const record = businessPartner(
      [{ BPTaxType: 'DO5', BPTaxLongNumber: '0043402266' }],
      { TaxNumber1: '' }
    );

    const properties = buildMappedProperties({
      input: record,
      mappings: [
        CEDULA_CHAIN[0],
        { ...CEDULA_CHAIN[1], isActive: false },
      ],
      fallbackConfig: { enabled: true },
    });

    // "" rather than null: TaxNumber1 exists and is blank in SAP. The disabled
    // row is never consulted, so the long number is not picked up.
    expect(properties.cedula).toBe('');
  });

  it('leaves single-mapping fields untouched either way', () => {
    const record = { BusinessPartner: '100051', BusinessPartnerName: 'ACME' };
    const mappings = [{ sourceField: 'BusinessPartnerName', targetField: 'name', isActive: true }];

    expect(buildMappedProperties({ input: record, mappings }).name).toBe('ACME');
    expect(buildMappedProperties({ input: record, mappings, fallbackConfig: { enabled: true } }).name).toBe('ACME');
  });
});

describe('normalizeSapBoolean', () => {
  it('converts the BoYesNoEnum values to real booleans', () => {
    expect(normalizeSapBoolean('tYES')).toBe(true);
    expect(normalizeSapBoolean('tNO')).toBe(false);
  });

  it('ignores case and surrounding blanks', () => {
    // El payload real manda 'tYES'; una config a mano puede traer 'tYes'.
    expect(normalizeSapBoolean('tYes')).toBe(true);
    expect(normalizeSapBoolean(' tno ')).toBe(false);
    expect(normalizeSapBoolean('TYES')).toBe(true);
  });

  it('leaves anything that is not the enum untouched', () => {
    // Nada de adivinar: un valor inesperado viaja tal cual y se ve en HubSpot,
    // en vez de convertirse en un false plausible pero inventado.
    expect(normalizeSapBoolean('tal vez')).toBe('tal vez');
    expect(normalizeSapBoolean('')).toBe('');
    expect(normalizeSapBoolean(null)).toBeNull();
    expect(normalizeSapBoolean(undefined)).toBeUndefined();
    expect(normalizeSapBoolean(0)).toBe(0);
    expect(normalizeSapBoolean(true)).toBe(true);
  });
});

describe('buildMappedProperties — campos booleanos de SAP', () => {
  const item = { ItemCode: '0010-0361', InventoryItem: 'tYES', SalesItem: 'tNO', Valid: 'tYES' };

  it('normalizes InventoryItem and SalesItem', () => {
    const properties = buildMappedProperties({
      input: item,
      mappings: [
        { sourceField: 'InventoryItem', targetField: 'es_inventariable', isActive: true },
        { sourceField: 'SalesItem', targetField: 'es_vendible', isActive: true },
      ],
    });

    expect(properties).toEqual({ es_inventariable: true, es_vendible: false });
  });

  it('normalizes Active, el campo de ContactEmployees', () => {
    // HubSpot rechazaba el contacto COMPLETO con 400 INVALID_OPTION porque la
    // propiedad `active` es una casilla y SAP manda el BoYesNoEnum.
    const properties = buildMappedProperties({
      input: { Name: 'Sofia Garcia', Active: 'tYES' },
      mappings: [
        { sourceField: 'Name', targetField: 'firstname', isActive: true },
        { sourceField: 'Active', targetField: 'active', isActive: true },
      ],
    });

    expect(properties).toEqual({ firstname: 'Sofia Garcia', active: true });

    const inactive = buildMappedProperties({
      input: { Active: 'tNO' },
      mappings: [{ sourceField: 'Active', targetField: 'active', isActive: true }],
    });

    expect(inactive).toEqual({ active: false });
  });

  it('leaves every other tYES/tNO field alone', () => {
    // Alcance deliberado: `Valid` tambien es un BoYesNoEnum, pero convertirlo
    // cambiaria lo que envia un mapeo que ningun cliente pidio tocar.
    const properties = buildMappedProperties({
      input: item,
      mappings: [{ sourceField: 'Valid', targetField: 'vigente', isActive: true }],
    });

    expect(properties).toEqual({ vigente: 'tYES' });
  });

  it('normalizes by SAP source field, whatever the HubSpot property is called', () => {
    const properties = buildMappedProperties({
      input: item,
      mappings: [{ sourceField: 'InventoryItem', targetField: 'cualquier_nombre', isActive: true }],
    });

    expect(properties).toEqual({ cualquier_nombre: true });
  });

  it('keeps a normalized false as a real value in a fallback chain', () => {
    // hasMappedValue(false) es true, asi que el primer mapeo gana y el segundo
    // no puede sobreescribirlo. Sin esto, un tNO se trataria como hueco.
    const properties = buildMappedProperties({
      input: item,
      mappings: [
        { _id: 1, sourceField: 'SalesItem', targetField: 'es_vendible', isActive: true },
        { _id: 2, sourceField: 'ItemCode', targetField: 'es_vendible', isActive: true },
      ],
      fallbackConfig: { enabled: true },
    });

    expect(properties).toEqual({ es_vendible: false });
  });
});

describe('normalizeHubspotPhone', () => {
  it('deja pasar un E.164 que ya viene bien', () => {
    expect(normalizeHubspotPhone('+50259877130')).toBe('+50259877130');
    expect(normalizeHubspotPhone('+18884827768')).toBe('+18884827768');
  });

  it('quita separadores cosméticos cuando el país ya está presente', () => {
    // No se inventa nada: el '+506' ya venía en el dato, solo se compacta.
    expect(normalizeHubspotPhone('+506 3192 3094')).toBe('+50631923094');
    expect(normalizeHubspotPhone('+1 (888) 482-7768')).toBe('+18884827768');
    expect(normalizeHubspotPhone('+1.888.482.7768')).toBe('+18884827768');
    expect(normalizeHubspotPhone('  +50631923094  ')).toBe('+50631923094');
  });

  it('conserva la extensión, que HubSpot sí acepta', () => {
    expect(normalizeHubspotPhone('+18884827768 ext 123')).toBe('+18884827768 ext 123');
    expect(normalizeHubspotPhone('+1 888 482 7768 x123')).toBe('+18884827768 ext 123');
    expect(normalizeHubspotPhone('+18884827768 ext. 123')).toBe('+18884827768 ext 123');
  });

  it('nulifica el caso reportado: 8 dígitos sin código de país', () => {
    // '3192 3094' es el valor real de Phone1 que devolvió INVALID_PHONE_NUMBER.
    // No se le pega un prefijo porque 8 dígitos son ambiguos entre +506 y +502:
    // un teléfono válido pero equivocado no lo detecta nadie.
    expect(normalizeHubspotPhone('3192 3094')).toBeNull();
    expect(normalizeHubspotPhone('2222-3333')).toBeNull();
    expect(normalizeHubspotPhone('50631923094')).toBeNull();
  });

  it('nulifica basura que no es un teléfono', () => {
    expect(normalizeHubspotPhone('8888 9999 / 2222 1111')).toBeNull();
    expect(normalizeHubspotPhone('no tiene')).toBeNull();
    expect(normalizeHubspotPhone('+0123456789')).toBeNull();
    expect(normalizeHubspotPhone('+')).toBeNull();
    expect(normalizeHubspotPhone(0)).toBeNull();
  });

  it('nulifica un E.164 más largo que los 15 dígitos del estándar', () => {
    expect(normalizeHubspotPhone('+1234567890123456')).toBeNull();
  });

  it('no toca los huecos: null, undefined y vacío viajan tal cual', () => {
    // '' significa "existe el campo y está vacío en SAP" y esa distinción la usa
    // la cadena de fallback; convertirlo a null la cambiaría sin necesidad.
    expect(normalizeHubspotPhone(null)).toBeNull();
    expect(normalizeHubspotPhone(undefined)).toBeUndefined();
    expect(normalizeHubspotPhone('')).toBe('');
    expect(normalizeHubspotPhone('   ')).toBe('   ');
  });
});

describe('buildMappedProperties — teléfonos de HubSpot', () => {
  it('nulifica phone cuando el Phone1 de SAP no es E.164', () => {
    const properties = buildMappedProperties({
      input: { CardCode: 'C001', Phone1: '3192 3094' },
      mappings: [{ _id: 1, sourceField: 'Phone1', targetField: 'phone', isActive: true }],
    });

    expect(properties.phone).toBeNull();
  });

  it('normaliza sin importar de qué campo de SAP venga', () => {
    const properties = buildMappedProperties({
      input: { to_BusinessPartnerAddress: { to_PhoneNumber: { PhoneNumber: '+506 3192 3094' } } },
      mappings: [{
        _id: 1,
        sourceField: 'to_BusinessPartnerAddress.to_PhoneNumber.PhoneNumber',
        targetField: 'phone',
        isActive: true,
      }],
    });

    expect(properties.phone).toBe('+50631923094');
  });

  it('no toca otros targetField que contienen teléfonos sin mapear', () => {
    const properties = buildMappedProperties({
      input: { Phone1: '3192 3094', Phone2: '2222 3333' },
      mappings: [
        { _id: 1, sourceField: 'Phone1', targetField: 'phone', isActive: true },
        { _id: 2, sourceField: 'Phone2', targetField: 'telefono_secundario', isActive: true },
      ],
    });

    expect(properties.phone).toBeNull();
    expect(properties.telefono_secundario).toBe('2222 3333');
  });

  it('un teléfono inválido no bloquea el siguiente eslabón de la cadena', () => {
    // Consecuencia deseada de normalizar ANTES de asignar: hasMappedValue(null)
    // es false, así que el fallback sigue buscando en vez de quedarse pegado.
    const properties = buildMappedProperties({
      input: { Phone1: '3192 3094', Phone2: '+50631923094' },
      mappings: [
        { _id: 1, sourceField: 'Phone1', targetField: 'phone', isActive: true },
        { _id: 2, sourceField: 'Phone2', targetField: 'phone', isActive: true },
      ],
      fallbackConfig: { enabled: true },
    });

    expect(properties.phone).toBe('+50631923094');
  });
});

// Guatemala: 8 dígitos locales. Costa Rica usa el mismo largo con otro código,
// que es exactamente la ambigüedad que hace falta declarar por tenant.
const GT_PHONE_CONFIG = Object.freeze({
  enabled: true,
  defaultCountryCode: '+502',
  nationalNumberLengths: [8],
  targetFields: ['phone', 'mobilephone'],
});

const CR_PHONE_CONFIG = Object.freeze({
  enabled: true,
  defaultCountryCode: '+506',
  nationalNumberLengths: [8],
  targetFields: ['phone'],
});

describe('normalizeHubspotPhone — con phoneNormalization del tenant', () => {
  it('completa el número local con el código de país declarado', () => {
    // El mismo '3192 3094' que hoy se va en null: ya no se adivina, el tenant
    // declaró que es Guatemala y que sus números locales tienen 8 dígitos.
    expect(normalizeHubspotPhone('3192 3094', GT_PHONE_CONFIG)).toBe('+50231923094');
    expect(normalizeHubspotPhone('5987-7130', GT_PHONE_CONFIG)).toBe('+50259877130');
  });

  it('el mismo número da otro resultado en otro tenant', () => {
    expect(normalizeHubspotPhone('3192 3094', CR_PHONE_CONFIG)).toBe('+50631923094');
  });

  it('solo agrega el "+" cuando el número ya traía el país pegado', () => {
    expect(normalizeHubspotPhone('50259877130', GT_PHONE_CONFIG)).toBe('+50259877130');
  });

  it('un local que empieza con los dígitos del país sigue siendo local', () => {
    // '50212345' son 8 dígitos = el largo local declarado. Leerlo como
    // país + 5 dígitos daría un número que no existe.
    expect(normalizeHubspotPhone('50212345', GT_PHONE_CONFIG)).toBe('+50250212345');
  });

  it('no toca el E.164 que ya venía bien', () => {
    expect(normalizeHubspotPhone('+18884827768', GT_PHONE_CONFIG)).toBe('+18884827768');
    expect(normalizeHubspotPhone('+506 3192 3094', GT_PHONE_CONFIG)).toBe('+50631923094');
  });

  it('conserva la extensión al completar el país', () => {
    expect(normalizeHubspotPhone('3192 3094 ext 12', GT_PHONE_CONFIG)).toBe('+50231923094 ext 12');
  });

  it('nulifica lo que no calza con el largo declarado', () => {
    expect(normalizeHubspotPhone('12345', GT_PHONE_CONFIG)).toBeNull();
    expect(normalizeHubspotPhone('123456789', GT_PHONE_CONFIG)).toBeNull();
  });

  it('nulifica basura aunque la config esté activa', () => {
    expect(normalizeHubspotPhone('8888 9999 / 2222 1111', GT_PHONE_CONFIG)).toBeNull();
    expect(normalizeHubspotPhone('no tiene', GT_PHONE_CONFIG)).toBeNull();
    expect(normalizeHubspotPhone('+0123456789', GT_PHONE_CONFIG)).toBeNull();
    expect(normalizeHubspotPhone('+', GT_PHONE_CONFIG)).toBeNull();
  });

  it('sigue sin tocar los huecos', () => {
    expect(normalizeHubspotPhone('', GT_PHONE_CONFIG)).toBe('');
    expect(normalizeHubspotPhone(null, GT_PHONE_CONFIG)).toBeNull();
    expect(normalizeHubspotPhone(undefined, GT_PHONE_CONFIG)).toBeUndefined();
  });

  it('una config a medio llenar no prefija ni revienta', () => {
    // Un TypeError acá tumbaría el sync completo por una config mal escrita.
    expect(normalizeHubspotPhone('31923094', { enabled: true })).toBeNull();
    expect(normalizeHubspotPhone('31923094', { enabled: true, defaultCountryCode: '+502' })).toBeNull();
    expect(normalizeHubspotPhone('31923094', { ...GT_PHONE_CONFIG, enabled: false })).toBeNull();
  });
});

describe('buildMappedProperties — phoneNormalization del tenant', () => {
  it('completa el país en todas las propiedades declaradas como teléfono', () => {
    const properties = buildMappedProperties({
      input: { CardCode: 'C001', Phone1: '3192 3094', Cellular: '5987 7130' },
      mappings: [
        { _id: 1, sourceField: 'Phone1', targetField: 'phone', isActive: true },
        { _id: 2, sourceField: 'Cellular', targetField: 'mobilephone', isActive: true },
      ],
      phoneConfig: GT_PHONE_CONFIG,
    });

    expect(properties).toEqual({ phone: '+50231923094', mobilephone: '+50259877130' });
  });

  it('deja intacto lo que la config NO declara como teléfono', () => {
    // El fieldMapping no distingue un teléfono de cualquier otro texto: si la
    // lista no lo nombra, no se toca. Tocarlo sería pérdida de dato silenciosa.
    const properties = buildMappedProperties({
      input: { Phone1: '3192 3094', Fax: '2222 3333' },
      mappings: [
        { _id: 1, sourceField: 'Phone1', targetField: 'phone', isActive: true },
        { _id: 2, sourceField: 'Fax', targetField: 'fax', isActive: true },
      ],
      phoneConfig: GT_PHONE_CONFIG,
    });

    expect(properties.phone).toBe('+50231923094');
    expect(properties.fax).toBe('2222 3333');
  });

  it('acepta una propiedad custom del portal y compara sin distinguir mayúsculas', () => {
    const properties = buildMappedProperties({
      input: { U_Tel: '3192 3094' },
      mappings: [{ _id: 1, sourceField: 'U_Tel', targetField: 'Telefono_Movil', isActive: true }],
      phoneConfig: { ...GT_PHONE_CONFIG, targetFields: ['telefono_movil'] },
    });

    expect(properties.Telefono_Movil).toBe('+50231923094');
  });

  it('una config sin targetFields protege igual la propiedad `phone`', () => {
    const properties = buildMappedProperties({
      input: { Phone1: '3192 3094' },
      mappings: [{ _id: 1, sourceField: 'Phone1', targetField: 'phone', isActive: true }],
      phoneConfig: { enabled: false },
    });

    expect(properties.phone).toBeNull();
  });

  it('un enabled sin país se ignora: vuelve la conducta histórica', () => {
    // La validación corre acá dentro, así que el documento a medio llenar no
    // llega crudo al normalizador ni prefija nada inventado.
    const properties = buildMappedProperties({
      input: { Phone1: '3192 3094' },
      mappings: [{ _id: 1, sourceField: 'Phone1', targetField: 'phone', isActive: true }],
      phoneConfig: { enabled: true, targetFields: ['phone'] },
    });

    expect(properties.phone).toBeNull();
  });

  it('sin phoneConfig la conducta es la de antes de esta config', () => {
    const properties = buildMappedProperties({
      input: { Phone1: '3192 3094', Phone2: '+506 3192 3094' },
      mappings: [
        { _id: 1, sourceField: 'Phone1', targetField: 'phone', isActive: true },
        { _id: 2, sourceField: 'Phone2', targetField: 'mobilephone', isActive: true },
      ],
    });

    expect(properties.phone).toBeNull();
    expect(properties.mobilephone).toBe('+506 3192 3094');
  });
});

describe('buildMappedProperties — excludeValues per mapping', () => {
  const roleRows = (...codes) => codes.map((code) => ({ BusinessPartnerRole: code }));
  const record = (...codes) => ({
    BusinessPartner: '100051',
    to_BusinessPartnerRole: roleRows(...codes),
  });
  const roleMapping = (excludeValues) => ({
    _id: 1,
    sourceField: 'to_BusinessPartnerRole.BusinessPartnerRole',
    targetField: 'role',
    isActive: true,
    ...(typeof excludeValues === 'undefined' ? {} : { excludeValues }),
  });
  const modes = [
    ['legacy mode', null],
    ['scan mode', { enabled: true }],
  ];

  describe.each(modes)('%s', (_label, fallbackConfig) => {
    const run = (input, mappings) => buildMappedProperties({ input, mappings, fallbackConfig });

    it('skips an excluded first row and uses the next one', () => {
      expect(run(record('ROLE_X', 'ROLE_A'), [roleMapping(['ROLE_X'])]).role).toBe('ROLE_A');
    });

    it('keeps the order when the excluded row is not first', () => {
      expect(run(record('ROLE_A', 'ROLE_X'), [roleMapping(['ROLE_X'])]).role).toBe('ROLE_A');
    });

    it('resolves to null (not an empty string) when every row is excluded', () => {
      const properties = run(record('ROLE_X'), [roleMapping(['ROLE_X'])]);

      expect(Object.prototype.hasOwnProperty.call(properties, 'role')).toBe(true);
      expect(properties.role).toBeNull();
    });

    it('still emits the excluded value when the option is absent', () => {
      expect(run(record('ROLE_X', 'ROLE_A'), [roleMapping()]).role).toBe('ROLE_X');
    });

    it('does not affect another mapping over the same record', () => {
      const mappings = [
        roleMapping(['ROLE_X']),
        { _id: 2, sourceField: 'to_BusinessPartnerRole.BusinessPartnerRole', targetField: 'other_role', isActive: true },
      ];
      const properties = run(record('ROLE_X', 'ROLE_A'), mappings);

      expect(properties.role).toBe('ROLE_A');
      expect(properties.other_role).toBe('ROLE_X');
    });

    it('returns null for a scalar source whose value is excluded', () => {
      const mappings = [{ _id: 1, sourceField: 'BusinessPartner', targetField: 'bp', isActive: true, excludeValues: ['100051'] }];

      expect(run(record('ROLE_A'), mappings).bp).toBeNull();
    });

    it.each([[[]], ['x'], [[null, '']], [{}], [null]])(
      'behaves like no option for invalid value %j',
      (invalid) => {
        expect(run(record('ROLE_X', 'ROLE_A'), [roleMapping(invalid)]).role).toBe('ROLE_X');
      },
    );

    it('compares trimmed values', () => {
      expect(run(record(' ROLE_X ', 'ROLE_A'), [roleMapping(['ROLE_X'])]).role).toBe('ROLE_A');
      expect(run(record('ROLE_X', 'ROLE_A'), [roleMapping([' ROLE_X '])]).role).toBe('ROLE_A');
    });
  });

  it('applies the configured priority among the remaining rows in scan mode', () => {
    const fallbackConfig = {
      enabled: true,
      collectionPriority: {
        to_BusinessPartnerRole: { field: 'BusinessPartnerRole', order: ['ROLE_X', 'ROLE_B', 'ROLE_A'] },
      },
    };
    const properties = buildMappedProperties({
      input: record('ROLE_A', 'ROLE_X', 'ROLE_B'),
      mappings: [roleMapping(['ROLE_X'])],
      fallbackConfig,
    });

    expect(properties.role).toBe('ROLE_B');
  });

  it('does not mutate the shared mapping list or leak the option to later mappings', () => {
    const mappings = [
      roleMapping(['ROLE_X']),
      { _id: 2, sourceField: 'to_BusinessPartnerRole.BusinessPartnerRole', targetField: 'later', isActive: true },
    ];

    expect(buildMappedProperties({ input: record('ROLE_X'), mappings }).later).toBe('ROLE_X');
  });
});
