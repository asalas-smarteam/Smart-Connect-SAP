// src/domain/business-partners/s4-business-partner-payload.service.js
import { expandS4ODataKeys } from '#domain/sap/s4-odata-payload.service.js';
import { PermanentWebhookError } from '#shared/errors/index.js';
import { toNonEmptyString } from '#shared/utils/string.utils.js';

// BusinessPartnerFullName es un campo CALCULADO de A_BusinessPartner: se puede leer pero no
// escribir. El tenant lo tiene mapeado porque es el que sirve para el sync SAP -> HubSpot;
// para crear hay que mandarlo en OrganizationBPName1.
const READ_ONLY_NAME_FIELD = 'BusinessPartnerFullName';
const WRITABLE_NAME_FIELD = 'OrganizationBPName1';

// Los tres campos que identifican el área de ventas donde se va a crear la oferta. Si alguno
// falta, `to_CustomerSalesArea[0]` queda con esa clave en `undefined`, y `JSON.stringify` la
// descarta en silencio: el POST sale sin decir nada y SAP lo rechaza recién en OData con
// "cliente no existe en el área de ventas" (o, peor, lo acepta en otra área distinta a la del
// documento). Fallar acá, antes de escribir nada en el maestro de clientes, evita ese hueco.
const SALES_AREA_FIELDS = [
  { key: 'salesOrganization', label: 'SalesOrganization' },
  { key: 'distributionChannel', label: 'DistributionChannel' },
  { key: 'division', label: 'Division' },
];

const PERSON_CATEGORY = '1';

// Person partners (category 1) carry FirstName/LastName instead of OrganizationBPName1. When
// the mapping only produced a full name, the first word is the FirstName and the remainder is
// the LastName; a single word goes to LastName alone (LastName is the one SAP always accepts).
function resolvePersonNames(rest, readOnlyName) {
  const firstName = toNonEmptyString(rest.FirstName);
  const lastName = toNonEmptyString(rest.LastName);

  if (firstName || lastName) {
    return { firstName, lastName };
  }

  const fullName = toNonEmptyString(rest[WRITABLE_NAME_FIELD]) || toNonEmptyString(readOnlyName);
  if (!fullName) {
    return { firstName: null, lastName: null };
  }

  const [first, ...others] = fullName.split(/\s+/);
  return others.length > 0
    ? { firstName: first, lastName: others.join(' ') }
    : { firstName: null, lastName: first };
}

function hasEntries(value) {
  return Boolean(value) && Object.keys(value).length > 0;
}

function assertSalesAreaIsComplete(salesArea) {
  const missing = SALES_AREA_FIELDS.filter(
    ({ key }) => !toNonEmptyString(salesArea?.[key])
  ).map(({ label }) => label);

  if (missing.length === 0) {
    return;
  }

  const plural = missing.length > 1;
  throw new PermanentWebhookError(
    `El área de ventas es requerida para crear el cliente en S/4: falta${plural ? 'n' : ''} ${missing.join(', ')} en salesArea, que debe salir del mapeo deal/orders-quotations o de la configuración s4SalesDocument`
  );
}

// The per-channel overlay is the policy for a distribution channel (grouping, reconciliation
// account, assignment group), so it wins over HubSpot-mapped values and over `defaults`. A
// channel missing from a non-empty table keeps today's payload and warns; a tenant with no
// table at all is simply not using this feature, so it stays silent.
function resolveChannelOverlay(creationConfig, channel, logger) {
  const table = creationConfig?.byDistributionChannel;

  if (!hasEntries(table)) {
    return {};
  }

  const overlay = Object.hasOwn(table, channel) ? table[channel] : null;

  if (!overlay) {
    logger?.warn?.({
      msg: 'Canal de distribucion sin fila en byDistributionChannel: se crea el cliente solo con los defaults',
      distributionChannel: channel,
    });
    return {};
  }

  return overlay;
}

export function buildS4BusinessPartnerCreatePayload({
  mappedCompany,
  creationConfig,
  salesArea,
  logger = null,
  category = 'organization',
}) {
  assertSalesAreaIsComplete(salesArea);

  const isPerson = category === 'person';
  const defaults = (isPerson ? creationConfig?.personDefaults : null) ?? creationConfig?.defaults ?? {};
  const channelOverlay = resolveChannelOverlay(creationConfig, salesArea.distributionChannel, logger);
  const expanded = expandS4ODataKeys(mappedCompany || {}, { logger });

  const { [READ_ONLY_NAME_FIELD]: readOnlyName, to_Customer: mappedCustomer, ...rest } = expanded;
  let payload;

  if (isPerson) {
    const { firstName, lastName } = resolvePersonNames(rest, readOnlyName);

    if (!firstName && !lastName) {
      throw new PermanentWebhookError(
        'El nombre de la persona es requerido para crear el cliente en S/4: el mapeo contact/businessPartner no produjo FirstName, LastName ni un nombre completo'
      );
    }

    const { [WRITABLE_NAME_FIELD]: _organizationName, ...personRest } = rest;
    payload = {
      ...personRest,
      ...defaults.BusinessPartner,
      ...channelOverlay.BusinessPartner,
      BusinessPartnerCategory: PERSON_CATEGORY,
      ...(firstName ? { FirstName: firstName } : {}),
      ...(lastName ? { LastName: lastName } : {}),
    };
    if (!firstName) {
      delete payload.FirstName;
    }
    if (!lastName) {
      delete payload.LastName;
    }
  } else {
    const name = toNonEmptyString(rest[WRITABLE_NAME_FIELD]) || toNonEmptyString(readOnlyName);

    if (!name) {
      throw new PermanentWebhookError(
        'El nombre de la empresa es requerido para crear el cliente en S/4: el mapeo company/businessPartner no produjo BusinessPartnerFullName ni OrganizationBPName1'
      );
    }

    // Precedencia: el mapeo llena, el default configurado pisa. Mismo orden que B1, donde el
    // default del tenant es la política y el dato de HubSpot es solo el relleno.
    payload = {
      ...rest,
      ...defaults.BusinessPartner,
      ...channelOverlay.BusinessPartner,
      [WRITABLE_NAME_FIELD]: name,
    };
  }

  const roles = Array.isArray(defaults.BusinessPartnerRole) ? defaults.BusinessPartnerRole : [];
  if (roles.length > 0) {
    payload.to_BusinessPartnerRole = roles.map((role) => ({ BusinessPartnerRole: role }));
  }

  const customer = {
    ...(mappedCustomer && typeof mappedCustomer === 'object' ? mappedCustomer : {}),
    ...defaults.Customer,
    ...channelOverlay.Customer,
  };

  if (hasEntries(defaults.CustomerCompany)) {
    customer.to_CustomerCompany = [{ ...defaults.CustomerCompany }];
  }

  // Unlike `defaults.CustomerCompany` (which replaces the entry), the channel overlay is MERGED
  // into the entry that carries the mapped CompanyCode, so that code is never lost.
  if (hasEntries(channelOverlay.CustomerCompany)) {
    const entries = Array.isArray(customer.to_CustomerCompany) && customer.to_CustomerCompany.length > 0
      ? customer.to_CustomerCompany
      : [{}];
    customer.to_CustomerCompany = entries.map((entry) => ({ ...entry, ...channelOverlay.CustomerCompany }));
  }

  // Tres fuentes, de menor a mayor precedencia: el default de la config (relleno), lo mapeado
  // desde la empresa (moneda, condición de pago, lista de precios...) y el área de ventas del
  // DOCUMENTO. Acá el dato de la empresa gana al default, a diferencia del resto del maestro:
  // así un tenant fija un valor para todos y un cliente puntual lo cambia con una propiedad. Un
  // campo vacío en HubSpot lo descarta el mapeo, y entonces rellena la config. El DOCUMENTO
  // gana siempre: el cliente tiene que quedar registrado en el área donde se le va a crear la
  // oferta, o SAP rechaza el documento con "cliente no existe en el área de ventas".
  const mappedSalesArea = Array.isArray(mappedCustomer?.to_CustomerSalesArea)
    ? mappedCustomer.to_CustomerSalesArea[0]
    : null;

  customer.to_CustomerSalesArea = [{
    ...defaults.CustomerSalesArea,
    ...(mappedSalesArea && typeof mappedSalesArea === 'object' ? mappedSalesArea : {}),
    ...channelOverlay.CustomerSalesArea,
    SalesOrganization: salesArea?.salesOrganization,
    DistributionChannel: salesArea?.distributionChannel,
    Division: salesArea?.division,
  }];

  payload.to_Customer = customer;

  return payload;
}

export default { buildS4BusinessPartnerCreatePayload };
