import { buildSellerFailureNote } from '../../../src/domain/webhooks/sellerFailureNote.service.js';

function sapError(message, { status = 400 } = {}) {
  const error = new Error(message);
  error.response = { status, data: { error: { message: { value: message } } } };
  return error;
}

function note({ error, lastError, context }) {
  error.sellerNoteContext = {
    sapOrigin: true,
    customer: { state: 'notCreated', cardCode: null },
    zeroPricedMaterials: [],
    ...context,
  };
  return buildSellerFailureNote({ error, lastError: lastError ?? error.message });
}

describe('buildSellerFailureNote', () => {
  it('returns null without context (other flows keep their text)', () => {
    expect(buildSellerFailureNote({ error: new Error('x'), lastError: 'x' })).toBeNull();
  });

  it('leaves our own clear messages alone', () => {
    const error = new Error('La cotización del canal 02 no tiene incoterm. Completa el incoterm del negocio y vuelve a enviarla.');
    error.sellerNoteContext = { sapOrigin: false, customer: { state: 'notCreated' }, zeroPricedMaterials: [] };

    expect(buildSellerFailureNote({ error, lastError: error.message })).toBeNull();
  });

  it('explains a country written in words', () => {
    const error = new Error('La propiedad Country del decalaje 89 tiene un valor no válido: República Dominicana');
    error.sellerNoteContext = { sapOrigin: false, customer: { state: 'notCreated' }, zeroPricedMaterials: [] };
    const result = buildSellerFailureNote({ error, lastError: error.message });

    expect(result.id).toBe('countryInWords');
    expect(result.body).toContain('República Dominicana');
    expect(result.body).toContain('El cliente no se creó en SAP. La cotización no se creó.');
    expect(result.body).not.toMatch(/decalaje|Country/);
  });

  it('explains an empty language', () => {
    const result = note({ error: sapError('Dirección estándar no tiene un idioma (details: [CVI_API/003] Clave de idioma (KNA1-SPRAS) es un campo de entrada obligatoria)') });

    expect(result.id).toBe('languageMissing');
    expect(result.body).toContain('no tiene idioma');
  });

  it('explains a region that does not exist for the country', () => {
    const result = note({ error: sapError('Para DO no se ha definido la región AM') });

    expect(result.id).toBe('regionNotFound');
    expect(result.body).toContain('La región "AM" no existe en SAP para el país DO.');
  });

  it('explains a material not enabled for the company and channel', () => {
    const result = note({
      error: sapError('Material 30000593 en org.ventas MQDO, canal distr.01, idioma 30000593 4 no está previsto (details: [/IWBEP/CX_MGW_BUSI_EXCEPTION] Se ha producido una excepción)'),
      context: { customer: { state: 'existing', cardCode: '114200' } },
    });

    expect(result.id).toBe('materialNotEnabled');
    expect(result.body).toContain('El producto 30000593 no está habilitado en SAP para la sociedad MQDO y el canal 01.');
    expect(result.body).toContain('El cliente ya existía en SAP (cliente 114200). La cotización no se creó.');
  });

  it('calls it a zero price only when a sent line had price 0', () => {
    const message = 'No se puede guardar el documento (details: [SLS_LORD/009] Documento incompleto)';
    const withZero = note({ error: sapError(message), context: { zeroPricedMaterials: ['30000001'] } });
    const withoutZero = note({ error: sapError(message) });

    expect(withZero.id).toBe('zeroPrice');
    expect(withZero.body).toContain('precio 0');
    expect(withoutZero.id).toBe('sapUnknown');
    expect(withoutZero.body).toContain('Documento incompleto');
  });

  it('says SAP could not be reached, with no server or internal text', () => {
    const error = new Error('getaddrinfo ENOTFOUND sap.example.internal');
    error.code = 'ENOTFOUND';
    const result = note({ error, context: { customer: { state: 'created', cardCode: '114300' } } });

    expect(result.id).toBe('sapUnavailable');
    expect(result.body).toContain('No se pudo conectar con SAP.');
    expect(result.body).toContain('El cliente se creó en SAP (cliente 114300). La cotización no se creó.');
    expect(result.body).not.toMatch(/ENOTFOUND|example/);
  });

  it('unknown SAP error: general phrase plus the SAP message, escaped', () => {
    const result = note({ error: sapError('Algo raro <b>pasó</b>') });

    expect(result.id).toBe('sapUnknown');
    expect(result.body).toContain('SAP no aceptó la solicitud.');
    expect(result.body).toContain('Mensaje de SAP: Algo raro &lt;b&gt;pasó&lt;/b&gt;');
  });

  it('unknown error that did not come from SAP is left alone', () => {
    const error = new Error('Something internal');
    error.sellerNoteContext = { sapOrigin: false, customer: { state: 'notCreated' }, zeroPricedMaterials: [] };

    expect(buildSellerFailureNote({ error, lastError: 'Something internal' })).toBeNull();
  });
});
