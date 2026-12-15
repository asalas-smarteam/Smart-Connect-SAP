// SAP BoObjectTypes used to follow a document back to its originating sales order.
export const SAP_OBJECT_TYPES = Object.freeze({
  invoice: 13,
  creditNote: 14,
  delivery: 15,
  order: 17,
  quotation: 23,
  purchaseRequest: 1470000113,
});

export const CANCELLATION_STATUS = 'csCancellation';

export const DEFAULT_MAX_HOPS = 4;

// Document types whose lines can be walked further up towards an order.
const WALKABLE_BASE_TYPES = new Set([
  SAP_OBJECT_TYPES.invoice,
  SAP_OBJECT_TYPES.creditNote,
  SAP_OBJECT_TYPES.delivery,
]);

export function isCancellationDocument(document) {
  return document?.CancelStatus === CANCELLATION_STATUS;
}

// Number(null) and Number('') are 0, so empty values are rejected explicitly.
function toPositiveInteger(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }

  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

// Keeps only the lines that point to a base document (BaseType -1 means none).
// Returns unique { baseType, baseEntry } pairs.
function extractBaseReferences(documentLines) {
  if (!Array.isArray(documentLines)) {
    return [];
  }

  const references = new Map();
  for (const line of documentLines) {
    const baseType = toPositiveInteger(line?.BaseType);
    const baseEntry = toPositiveInteger(line?.BaseEntry);
    if (baseType !== null && baseEntry !== null) {
      references.set(`${baseType}:${baseEntry}`, { baseType, baseEntry });
    }
  }

  return [...references.values()];
}

// Walks BaseType/BaseEntry upwards until an order (BaseType 17) is reached.
// DocEntry sequences are per object type, so a base is always identified by the
// (baseType, baseEntry) pair. `fetchDocument({ baseType, docEntry })` is an
// injected port that returns the SAP document or null.
export async function resolveOrderDocEntries({
  documentLines,
  fetchDocument,
  maxHops = DEFAULT_MAX_HOPS,
}) {
  const orderDocEntries = new Set();
  const unresolved = [];
  const visited = new Set();
  let deepestHop = 0;

  async function walk(lines, depth) {
    for (const { baseType, baseEntry } of extractBaseReferences(lines)) {
      if (baseType === SAP_OBJECT_TYPES.order) {
        orderDocEntries.add(baseEntry);
        continue;
      }

      if (!WALKABLE_BASE_TYPES.has(baseType)) {
        unresolved.push({ reason: 'unsupported_base_type', baseType, baseEntry });
        continue;
      }

      const key = `${baseType}:${baseEntry}`;
      if (visited.has(key)) {
        continue;
      }

      if (depth >= maxHops) {
        unresolved.push({ reason: 'max_hops', baseType, baseEntry });
        continue;
      }

      visited.add(key);
      deepestHop = Math.max(deepestHop, depth + 1);

      let document;
      try {
        document = await fetchDocument({ baseType, docEntry: baseEntry });
      } catch (error) {
        unresolved.push({
          reason: 'fetch_failed',
          baseType,
          baseEntry,
          error: error?.message ?? String(error),
        });
        continue;
      }

      if (!document) {
        unresolved.push({ reason: 'not_found', baseType, baseEntry });
        continue;
      }

      await walk(document.DocumentLines, depth + 1);
    }
  }

  await walk(documentLines, 0);

  return { orderDocEntries: [...orderDocEntries], hops: deepestHop, unresolved };
}
