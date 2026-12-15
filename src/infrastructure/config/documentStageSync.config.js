export const DOCUMENT_STAGE_SYNC_CONFIG_KEY = 'documentStageSync';

export const DOCUMENT_TYPES = ['purchaseRequest', 'delivery', 'invoice', 'creditNote'];

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function normalizeStages(stages) {
  if (!isPlainObject(stages)) return {};

  const result = {};
  for (const [pipelineId, stageId] of Object.entries(stages)) {
    if (stageId === null || stageId === undefined) continue;
    const normalized = String(stageId).trim();
    if (normalized) result[pipelineId] = normalized;
  }
  return result;
}

function normalizeNumberProperty(value) {
  if (typeof value !== 'string') return null;
  return value.trim() || null;
}

function normalizeDocument(value) {
  if (!isPlainObject(value)) return { isRequired: false, stages: {}, numberProperty: null };

  return {
    isRequired: value.isRequired === true || value.isRequired === 'true',
    stages: normalizeStages(value.stages),
    numberProperty: normalizeNumberProperty(value.numberProperty),
  };
}

function normalizeDocumentStageSyncConfig(value) {
  const documents = {};
  if (!isPlainObject(value) || !isPlainObject(value.documents)) return { documents };

  for (const documentType of DOCUMENT_TYPES) {
    if (documentType in value.documents) {
      documents[documentType] = normalizeDocument(value.documents[documentType]);
    }
  }
  return { documents };
}

/**
 * Reads the tenant `documentStageSync` configuration: one HubSpot dealstage per
 * SAP document type and per HubSpot pipeline. A tenant without the key gets an
 * empty `documents` map.
 */
export async function getDocumentStageSyncConfig({ tenantContext, tenantModels } = {}) {
  const Configuration = (tenantContext?.tenantModels ?? tenantModels)?.Configuration;

  if (typeof Configuration?.findOne !== 'function') {
    return { documents: {} };
  }

  const query = Configuration.findOne({ key: DOCUMENT_STAGE_SYNC_CONFIG_KEY });
  const configuration = typeof query?.lean === 'function' ? await query.lean() : await query;

  return normalizeDocumentStageSyncConfig(configuration?.value);
}

export default { getDocumentStageSyncConfig, DOCUMENT_STAGE_SYNC_CONFIG_KEY, DOCUMENT_TYPES };
