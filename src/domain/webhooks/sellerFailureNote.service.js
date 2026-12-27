import { toNonEmptyString } from '#shared/utils/string.utils.js';
import { isSapUnavailableError } from '#domain/warehouses/stock-notice.service.js';

// The note a seller reads when the S/4 customer or the quotation could not be created, for tenants
// that turned `requireMessageHS.sellerFailureNotes` on. It replaces the raw SAP text, nothing else:
// the event keeps its `lastError` and its `sapAudit` untouched, which is where the full technical
// detail stays.
//
// Rule of the module: a case is translated ONLY when it can be told apart with certainty (a SAP
// message code or a fixed SAP sentence, a value computed from what was sent, or one of our own
// fixed error sentences). A failure that came from SAP and matches nothing gets a general sentence
// plus SAP's own message. A failure that did not come from SAP and matches nothing is left alone
// (`null`): notes that are already clear (tax id, incoterm, date, salesperson...) never pass through
// here.
//
// Pure on purpose: the text is what has to be reviewable without starting anything.

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export const CUSTOMER_STATES = Object.freeze({
  notCreated: 'notCreated',
  created: 'created',
  existing: 'existing',
});

const FIX = Object.freeze({
  resend: 'Corrige el dato y vuelve a enviar la cotización.',
  admin: 'Avisa al administrador de la integración.',
  later: 'Vuelve a enviar la cotización más tarde.',
});

function listMaterials(materials) {
  return materials.map((material) => `<strong>${escapeHtml(material)}</strong>`).join(', ');
}

// Each rule: `match(ctx)` returns null (no) or the params of the match; `describe(params)` gives
// `{ reason, fix, customerExtra?, sapMessage? }`. Rules are tried in order, so the specific ones
// come first. `sapOrigin` rules only apply to an error a recorded SAP call threw; `ownError` rules
// only to one that did not.
const RULES = [
  {
    id: 'countryInWords',
    ownError: true,
    match: ({ text }) => /^La propiedad Country del decalaje \d+ tiene un valor no válido: (.+)$/s.exec(text)?.slice(1) ?? null,
    describe: ([value]) => ({
      reason: `El país de la empresa está escrito como "${escapeHtml(value)}". Debe indicarse con el código de país de dos letras (por ejemplo, DO).`,
      fix: FIX.resend,
    }),
  },
  {
    id: 'countryMissing',
    sapOrigin: true,
    match: ({ text }) => (/Dirección incompleta: Introduzca el país\/la región/i.test(text) ? [] : null),
    describe: () => ({
      reason: 'A la dirección de la empresa le falta el país. Debe indicarse con el código de país de dos letras (por ejemplo, DO).',
      fix: FIX.resend,
    }),
  },
  {
    id: 'regionNotFound',
    sapOrigin: true,
    match: ({ text }) => /Para (\S+) no se ha definido la región (\S+)/i.exec(text)?.slice(1)
      ?? (/\[AM\/215\]/.test(text) ? [] : null),
    describe: ([country, region]) => ({
      reason: country && region
        ? `La región "${escapeHtml(region)}" no existe en SAP para el país ${escapeHtml(country)}.`
        : 'La región de la empresa no existe en SAP para su país.',
      fix: 'Corrige la región de la empresa y vuelve a enviar la cotización.',
    }),
  },
  {
    id: 'languageMissing',
    sapOrigin: true,
    match: ({ text }) => (/KNA1-SPRAS|no tiene un idioma/i.test(text) ? [] : null),
    describe: () => ({
      reason: 'La empresa no tiene idioma, y SAP lo exige para crear el cliente.',
      fix: 'Completa el idioma de la empresa y vuelve a enviar la cotización.',
    }),
  },
  {
    id: 'emailInvalid',
    sapOrigin: true,
    match: ({ text }) => (/Dirección correo electrónico .* no válido/i.test(text) ? [] : null),
    describe: () => ({
      reason: 'El correo electrónico de la empresa no es válido para SAP.',
      fix: 'Corrígelo en la empresa y vuelve a enviar la cotización.',
    }),
  },
  {
    id: 'taxNumberType',
    sapOrigin: true,
    match: ({ text }) => (/Indique un tipo núm\.identif\.fiscal/i.test(text) ? [] : null),
    describe: () => ({
      reason: 'A la empresa le falta el tipo de número de identificación fiscal que SAP exige.',
      fix: 'Revisa el número de identificación fiscal de la empresa y vuelve a enviar la cotización. Si ya está completo, avisa al administrador de la integración.',
    }),
  },
  {
    id: 'incotermLocation',
    sapOrigin: true,
    match: ({ text }) => (/Indique una ubicación de incoterms/i.test(text) ? [] : null),
    describe: () => ({
      reason: 'A la cotización le falta la ubicación del incoterm.',
      fix: 'Completa la ubicación del incoterm en el negocio y vuelve a enviar la cotización.',
    }),
  },
  {
    id: 'materialNotEnabled',
    sapOrigin: true,
    match: ({ text }) => /Material (\S+) en org\.ventas (\S+), canal distr\.(\S+?),/i.exec(text)?.slice(1) ?? null,
    describe: ([material, organization, channel]) => ({
      reason: `El producto ${escapeHtml(material)} no está habilitado en SAP para la sociedad ${escapeHtml(organization)} y el canal ${escapeHtml(channel)}.`,
      fix: 'Pide que lo habiliten, o cambia la sociedad o el canal del negocio, y vuelve a enviar la cotización.',
    }),
  },
  {
    id: 'orderClassNotEnabled',
    sapOrigin: true,
    match: ({ text }) => /En Área de ventas <([^,>]+), ([^,>]+), [^>]+> no está prevista la clase de pedido/i.exec(text)?.slice(1) ?? null,
    describe: ([organization, channel]) => ({
      reason: `SAP no tiene habilitado este tipo de cotización para el área de ventas ${escapeHtml(organization)}/${escapeHtml(channel)}.`,
      fix: FIX.admin,
    }),
  },
  {
    id: 'salesAreaUndetermined',
    sapOrigin: true,
    match: ({ text }) => (/No se ha podido determinar un área de ventas/i.test(text) ? [] : null),
    describe: () => ({
      reason: 'SAP no pudo determinar el área de ventas del negocio.',
      fix: 'Revisa la organización de ventas y el canal de distribución del negocio y vuelve a enviar la cotización.',
    }),
  },
  {
    // The price condition is missing: SAP says it with its own code (SLS_LORD/801).
    id: 'priceConditionMissing',
    sapOrigin: true,
    match: ({ text }) => (/\[SLS_LORD\/801\]/.test(text) ? [] : null),
    describe: () => ({
      reason: 'SAP no encontró un precio vigente para uno de los productos de la cotización.',
      fix: 'Revisa que los productos tengan precio en SAP para la sociedad y el canal del negocio, y vuelve a enviar la cotización.',
    }),
  },
  {
    // SAP only says "Documento incompleto" (SLS_LORD/009) for many reasons. It is called a zero
    // price only when a line that was sent really had price 0.
    id: 'zeroPrice',
    sapOrigin: true,
    match: ({ text, zeroPricedMaterials }) => (/\[SLS_LORD\/009\]/.test(text) && zeroPricedMaterials.length > 0
      ? [zeroPricedMaterials]
      : null),
    describe: ([materials]) => ({
      reason: materials.length === 1
        ? `El producto ${listMaterials(materials)} tiene precio 0 en la cotización y SAP no la acepta así.`
        : `Los productos ${listMaterials(materials)} tienen precio 0 en la cotización y SAP no la acepta así.`,
      fix: 'Corrige el precio de esas líneas y vuelve a enviar la cotización.',
    }),
  },
  {
    id: 'customerRequiredFields',
    sapOrigin: true,
    match: ({ text }) => (/FSBP_GENERIC\/008|es un campo de entrada obligatoria|Campo obligatorio .* no completado/i.test(text) ? [] : null),
    describe: () => ({
      reason: 'SAP exige datos del cliente que no se enviaron al crearlo (por ejemplo, condiciones de pago o cuenta asociada).',
      fix: FIX.admin,
      sapMessage: true,
    }),
  },
  {
    id: 'customerExtensionData',
    ownError: true,
    match: ({ text }) => (/is not a customer \(A_Customer not found\)|has no company data to copy|has no sales area data to copy/.test(text) ? [] : null),
    describe: () => ({
      reason: 'El cliente ya existe en SAP, pero no tiene los datos necesarios para extenderlo a la sociedad y al canal del negocio.',
      fix: FIX.admin,
      customerExtra: 'No se pudo extenderlo a la sociedad y al canal del negocio.',
    }),
  },
  {
    id: 'customerExtensionConfig',
    ownError: true,
    match: ({ text }) => (/is configured for sales organization|Required sales area fields are empty/.test(text) ? [] : null),
    describe: () => ({
      reason: 'Falta configuración para extender el cliente a la sociedad y al canal del negocio.',
      fix: FIX.admin,
      customerExtra: 'No se pudo extenderlo a la sociedad y al canal del negocio.',
    }),
  },
  {
    id: 'noCompanyOrContact',
    ownError: true,
    match: ({ text }) => (/A company or a contact is required to resolve the S\/4 business partner/.test(text) ? [] : null),
    describe: () => ({
      reason: 'El negocio no tiene empresa ni contacto asociado, y se necesita uno para crear el cliente.',
      fix: 'Asocia la empresa al negocio y vuelve a enviar la cotización.',
    }),
  },
];

function customerLine({ state, cardCode, extra }) {
  const number = toNonEmptyString(cardCode);

  if (state === CUSTOMER_STATES.created) {
    return `El cliente se creó en SAP${number ? ` (cliente ${escapeHtml(number)})` : ''}.`;
  }

  if (state === CUSTOMER_STATES.existing) {
    return `El cliente ya existía en SAP${number ? ` (cliente ${escapeHtml(number)})` : ''}.${extra ? ` ${extra}` : ''}`;
  }

  return 'El cliente no se creó en SAP.';
}

function render({ reason, fix, customer, sapMessageHtml = '' }) {
  return '<p><strong>No se pudo crear la cotización en SAP</strong></p>'
    + `<p>${reason}</p>`
    + sapMessageHtml
    + `<p>${customerLine(customer)} La cotización no se creó.</p>`
    + `<p>${fix}</p>`;
}

/**
 * Returns `{ id, body }`, or `null` when the failure is not one this note is about (the caller then
 * keeps the original text).
 *
 * `error.sellerNoteContext` is set by the quotation use case and only for S/4:
 *   - `sapOrigin`: the error is the one a recorded SAP call threw (so it came from SAP, not from us
 *     or from HubSpot);
 *   - `customer`: `{ state, cardCode }`, where the customer stands;
 *   - `zeroPricedMaterials`: materials sent with price 0.
 */
export function buildSellerFailureNote({ error, lastError } = {}) {
  const context = error?.sellerNoteContext;

  if (!context || typeof context !== 'object') {
    return null;
  }

  const text = toNonEmptyString(lastError) ?? toNonEmptyString(error?.message) ?? '';
  const sapOrigin = context.sapOrigin === true;
  const customer = {
    state: context.customer?.state ?? CUSTOMER_STATES.notCreated,
    cardCode: context.customer?.cardCode ?? null,
    extra: null,
  };
  const ctx = {
    text,
    zeroPricedMaterials: Array.isArray(context.zeroPricedMaterials) ? context.zeroPricedMaterials : [],
  };

  for (const rule of RULES) {
    if ((rule.sapOrigin && !sapOrigin) || (rule.ownError && sapOrigin)) {
      // eslint-disable-next-line no-continue
      continue;
    }

    const params = rule.match(ctx);

    if (params) {
      const description = rule.describe(params);

      return {
        id: rule.id,
        body: render({
          reason: description.reason,
          fix: description.fix,
          customer: { ...customer, extra: description.customerExtra ?? null },
          sapMessageHtml: description.sapMessage && text
            ? `<p>Mensaje de SAP: ${escapeHtml(text)}</p>`
            : '',
        }),
      };
    }
  }

  if (!sapOrigin) {
    return null;
  }

  // SAP did not answer at all (no connection, timeout, 5xx): there is no message of SAP to show.
  if (!error?.response?.data && isSapUnavailableError(error)) {
    return {
      id: 'sapUnavailable',
      body: render({ reason: 'No se pudo conectar con SAP.', fix: FIX.later, customer }),
    };
  }

  if (error?.response?.status >= 500) {
    return {
      id: 'sapUnavailable',
      body: render({ reason: 'SAP no respondió correctamente.', fix: FIX.later, customer }),
    };
  }

  return {
    id: 'sapUnknown',
    body: render({
      reason: 'SAP no aceptó la solicitud.',
      fix: 'Revisa los datos del negocio y de la empresa y vuelve a enviar la cotización. Si el problema continúa, avisa al administrador de la integración.',
      customer,
      sapMessageHtml: text ? `<p>Mensaje de SAP: ${escapeHtml(text)}</p>` : '',
    }),
  };
}

export default { buildSellerFailureNote, CUSTOMER_STATES };
