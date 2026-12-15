const SAP_FIELD_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FILTER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*\s+(eq|ne|gt|ge|lt|le)\s+(?:'[^']*'|-?\d+(?:\.\d+)?|true|false|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})?)$/i;

function cleanValue(value) {
  return String(value || '').trim();
}

function normalizeBaseUrl(baseUrl) {
  return cleanValue(baseUrl).replace(/\/+$/, '');
}

function normalizePath(path) {
  const cleaned = cleanValue(path).split('?')[0].split('#')[0];
  if (!cleaned) {
    return '';
  }

  return `/${cleaned.replace(/^\/+/, '')}`;
}

// Contextos cuyos sourceField NO son campos de cabecera de la entidad SAP que
// se consulta: viajan dentro de una colección anidada (ContactEmployees) o de
// una entidad aparte (BPAddresses). Meterlos en el $select hace que el Service
// Layer rechace el request completo.
const SELECT_EXCLUDED_SOURCE_CONTEXTS = new Set(['contactEmployee', 'bpAddress']);

function sanitizeSelectFields(mappings) {
  if (!Array.isArray(mappings) || mappings.length === 0) {
    return [];
  }

  const unique = new Set();

  mappings.filter(
    (mapping) => !SELECT_EXCLUDED_SOURCE_CONTEXTS.has(mapping.sourceContext)
      && mapping.includeInServiceLayerSelect !== false
  )
    .forEach((mapping) => {
      const field = cleanValue(mapping.sourceField);

      if (field && SAP_FIELD_PATTERN.test(field)) {
        unique.add(field);
      }
    });

  return Array.from(unique);
}

const additionalFieldsEnvByObjectType = {
  company: 'COMPANY_ADD_FIELDS_URL_SAP',
  product: 'PRODUCT_ADD_FIELDS_URL_SAP',
  deal: 'DEAL_ADD_FIELDS_URL_SAP'
};

function getAdditionalFieldsByObjectType(objectType) {
  const envName = additionalFieldsEnvByObjectType[objectType];
  if (!envName) {
    return [];
  }

  const rawFields = cleanValue(process.env[envName]);
  if (!rawFields) {
    return [];
  }

  return rawFields
    .split(',')
    .map((field) => cleanValue(field))
    .filter((field) => field && SAP_FIELD_PATTERN.test(field));
}

// Campos que una tarea necesita por diseño, y que por eso NO viajan como FieldMapping: si
// dependieran de una fila del admin, un tenant que la borre rompería la tarea en silencio.
//
// La reconciliación de facturas resuelve el negocio de HubSpot por el linaje de SAP
// (DocumentLines[].BaseEntry con BaseType 17 apuntando al DocEntry de la orden), así que sin
// DocumentLines no puede identificar ninguna orden y descartaría todas las facturas.
//
// Este mecanismo SOLO existe acá, en buildServiceLayerUrl: sólo cubre objectType 'invoice' y 'delivery' en
// modo SERVICE_LAYER. Una ClientConfig de facturas en STORE_PROCEDURE, SQL_SCRIPT, API o
// S4_ODATA nunca pasa por este builder, así que nunca trae DocumentLines y descarta el 100%
// de las facturas sin que nada lo señale.
const requiredFieldsByObjectType = {
  invoice: ['DocumentLines'],
  // Deliveries are read like invoices: the stage sync walks DocumentLines back to the order.
  delivery: ['DocumentLines'],
  // Credit notes are walked back to the order like invoices. CancelStatus is also required
  // so the stage sync can tell a regular credit note (csNo) from a cancellation document.
  creditNote: ['DocumentLines', 'CancelStatus'],
};

function getRequiredFieldsByObjectType(objectType) {
  return requiredFieldsByObjectType[objectType] ?? [];
}

function sanitizeControlledFilter(filter) {
  const value = cleanValue(filter);
  if (!value) return '';

  const pattern = new RegExp(FILTER_PATTERN.source); // evita estado compartido
  if (!pattern.test(value)) {
    throw new Error(`Controlled $filter has invalid format: ${value}`);
  }

  return value;
}

function buildOrderByClause(orderBy) {
  if (!Array.isArray(orderBy) || orderBy.length === 0) {
    return '';
  }

  const parts = orderBy
    .map((entry) => {
      const property = cleanValue(entry?.property);
      if (!property || !SAP_FIELD_PATTERN.test(property)) {
        return null;
      }

      const direction = cleanValue(entry?.direction).toLowerCase() === 'asc' ? 'asc' : 'desc';
      return `${property} ${direction}`;
    })
    .filter(Boolean);

  return parts.join(',');
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function resolveDynamicFilterValue(clientConfig, options, dynamicType = 'datetime') {
  // TEST ONLY: set SAP_TEST_FIXED_DATETIME=2026-06-26T13:40:00 in .env to pin the dynamic date. Remove when done.
  if (process.env.SAP_TEST_FIXED_DATETIME && dynamicType === 'datetime') {
    return process.env.SAP_TEST_FIXED_DATETIME;
  }

  const nowDate = options?.now instanceof Date ? options.now : new Date();

  // 'date' anchors the dynamic filter to the start of the current (local) day. Used to
  // fetch "everything updated today". SAP UpdateDate values are stored at T00:00:00Z, so
  // comparing against today's midnight is the correct lower bound.
  if (dynamicType === 'date') {
    const day = `${nowDate.getFullYear()}-${pad2(nowDate.getMonth() + 1)}-${pad2(nowDate.getDate())}`;
    return `${day}T00:00:00Z`;
  }

  const intervalMinutes = Number(options?.dynamicIntervalMinutes ?? clientConfig?.intervalMinutes);
  if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) {
    return null;
  }

  const past = new Date(nowDate.getTime() - intervalMinutes * 60000);

  // 'time' resolves to the HH:mm:ss of (now - interval), using local wall-clock components
  // to match SAP's UpdateTime (Edm.String 'HH:mm:ss' in the server timezone). It is compared
  // as a quoted string in the $filter.
  if (dynamicType === 'time') {
    return `${pad2(past.getHours())}:${pad2(past.getMinutes())}:${pad2(past.getSeconds())}`;
  }

  return past.toISOString().split('.')[0];
}

function formatLocalDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T00:00:00Z`;
}

function formatLocalTime(date) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

// When a catch-up lower bound is present, the dynamic date and time filters stop being
// independent conditions: `UpdateTime ge T` alone would drop documents updated on a later day
// at an earlier time. Returns the pair's properties, or null when the combination does not apply.
function resolveDynamicSincePair(configFilters, options) {
  if (!(options?.dynamicSince instanceof Date) || Number.isNaN(options.dynamicSince.getTime())) {
    return null;
  }
  if (options?.skipDynamicFilters === true || !Array.isArray(configFilters)) {
    return null;
  }

  const findDynamic = (type) => configFilters.find(
    (filter) => filter?.isDynamic === true && cleanValue(filter?.dynamicType) === type
  );
  const dateFilter = findDynamic('date');
  const timeFilter = findDynamic('time');
  const dateProperty = cleanValue(dateFilter?.property);
  const timeProperty = cleanValue(timeFilter?.property);

  if (!dateProperty || !timeProperty) {
    return null;
  }

  return { dateFilter, timeFilter, dateProperty, timeProperty };
}

export function buildServiceLayerUrl(clientConfig, mappings, options = {}) {
  const modeName = clientConfig?.integrationModeId?.name || clientConfig?.integrationModeName;
  if (modeName !== 'SERVICE_LAYER') {
    throw new Error('buildServiceLayerUrl only supports SERVICE_LAYER mode');
  }

  const baseUrl = normalizeBaseUrl(clientConfig?.serviceLayerBaseUrl);
  const path = normalizePath(clientConfig?.serviceLayerPath);

  if (!baseUrl || !path) {
    throw new Error('serviceLayerBaseUrl and serviceLayerPath are required');
  }

  const selectFields = sanitizeSelectFields(mappings);
  const additionalFields = getAdditionalFieldsByObjectType(clientConfig?.objectType);
  // El guard corre SOLO sobre lo que viene de configuración (mappings + campos
  // adicionales por env). requiredFields se agrega DESPUÉS: si entrara antes, un
  // objectType con requiredFields (hoy solo 'invoice') nunca podría disparar este
  // error, y un tenant sin ningún mapping activo de facturas pasaría con un $select
  // que trae igual algo (DocumentLines), leería registros y enviaría cero sin que
  // nada lo señale — el SyncLog queda "completado" en silencio.
  if (selectFields.length === 0 && additionalFields.length === 0) {
    throw new Error('At least one active mapping with a valid sourceField is required');
  }

  const requiredFields = getRequiredFieldsByObjectType(clientConfig?.objectType);
  const mergedSelectFields = Array.from(new Set([
    ...selectFields,
    ...additionalFields,
    ...requiredFields,
  ]));

  const queryParts = [`$select=${mergedSelectFields.join(',')}`];
  const configFilters = clientConfig?.filters;
  const controlledFilter = sanitizeControlledFilter(options.controlledFilter);
  const conditions = [];
  const sincePair = resolveDynamicSincePair(configFilters, options);
  let sinceConditionAdded = false;

  if (Array.isArray(configFilters) && configFilters.length > 0) {
    configFilters.forEach((filter, index) => {
      if (sincePair && (filter === sincePair.dateFilter || filter === sincePair.timeFilter)) {
        if (!sinceConditionAdded) {
          const day = formatLocalDate(options.dynamicSince);
          const time = formatLocalTime(options.dynamicSince);
          conditions.push(
            `(${sincePair.dateProperty} gt ${day} or (${sincePair.dateProperty} eq ${day} and ${sincePair.timeProperty} ge '${time}'))`
          );
          sinceConditionAdded = true;
        }
        return;
      }

      const property = cleanValue(filter?.property);
      const operator = cleanValue(filter?.operator).toLowerCase();

      if (!property) {
        throw new Error(`Filter at index ${index} has an empty property`);
      }

      let value = filter?.value;
      const dynamicType = filter?.isDynamic === true
        ? (cleanValue(filter?.dynamicType) || 'datetime')
        : 'datetime';
      if (filter?.isDynamic === true) {
        if (options?.skipDynamicFilters === true) {
          return;
        }

        value = resolveDynamicFilterValue(clientConfig, options, dynamicType);
      }

      if (value === null || typeof value === 'undefined') {
        throw new Error(`Filter at index ${index} requires a value`);
      }

      const stringValue = String(value);

      switch (operator) {
        case 'eq':
        case 'ne': {
          const normalizedValue = typeof value === 'string'
            ? `'${stringValue.replace(/'/g, "''")}'`
            : stringValue;
          conditions.push(`${property} ${operator} ${normalizedValue}`);
          return;
        }
        case 'ne_or_null': {
          // `col ne 'X'` deja fuera los registros donde la columna es null (en
          // OData, igual que en SQL, comparar contra null da "unknown"). El OR
          // explícito los conserva: es el 'ne' que necesitan los campos
          // opcionales como GlobalLocationNumber.
          const normalizedValue = typeof value === 'string'
            ? `'${stringValue.replace(/'/g, "''")}'`
            : stringValue;
          conditions.push(`(${property} eq null or ${property} ne ${normalizedValue})`);
          return;
        }
        case 'in': {
          // OData v2 no tiene `in`: se renderiza como grupo OR, igual que en el builder
          // de S/4. El parentesis es obligatorio — sin el, el `and` que une los demas
          // filtros se aplicaria solo al ultimo miembro del OR y la consulta traeria
          // registros fuera del conjunto pedido.
          const values = Array.isArray(value) ? value : [value];
          const members = values
            .filter((entry) => entry !== null
              && typeof entry !== 'undefined'
              && String(entry).trim() !== '')
            .map((entry) => {
              // Los codigos numericos (ItemsGroupCode es Edm.Int32) viajan sin comillas:
              // B1 rechaza el request si se los compara contra un literal string. Ojo que
              // no se puede usar cleanValue() para descartar vacios, porque `0` y `false`
              // caen en su `value || ''` y se perderian miembros validos del OR.
              const literal = typeof entry === 'number' || typeof entry === 'boolean'
                ? String(entry)
                : `'${String(entry).replace(/'/g, "''")}'`;
              return `${property} eq ${literal}`;
            });

          if (members.length === 0) {
            throw new Error(`Filter at index ${index} requires at least one value for 'in'`);
          }

          conditions.push(members.length === 1 ? members[0] : `(${members.join(' or ')})`);
          return;
        }
        case 'ge': {
          // Time values (SAP UpdateTime Edm.String 'HH:mm:ss') are compared as quoted strings.
          const geValue = dynamicType === 'time'
            ? `'${stringValue.replace(/'/g, "''")}'`
            : stringValue;
          conditions.push(`${property} ge ${geValue}`);
          return;
        }
        case 'startswith':
          conditions.push(`startswith(${property},'${stringValue.replace(/'/g, "''")}')`);
          return;
        case 'not_startswith':
          conditions.push(`not startswith(${property},'${stringValue.replace(/'/g, "''")}')`);
          return;
        default:
          throw new Error(`Unsupported SAP filter operator: ${operator}`);
      }
    });

  }

  if (controlledFilter) {
    conditions.push(controlledFilter);
  }

  if (conditions.length > 0) {
    const filterString = conditions.join(' and ');
    queryParts.push(`$filter=${encodeURIComponent(filterString)}`);
  }

  const orderByClause = buildOrderByClause(clientConfig?.orderBy);
  if (orderByClause) {
    queryParts.push(`$orderby=${encodeURIComponent(orderByClause)}`);
  }

  return `${baseUrl}/b1s/v2${path}?${queryParts.join('&')}`;
}

export default {
  buildServiceLayerUrl,
};
