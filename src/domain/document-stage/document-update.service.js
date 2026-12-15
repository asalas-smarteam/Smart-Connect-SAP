export const UPDATE_REASONS = Object.freeze({
  UPDATE_REQUIRED: 'update_required',
  NOTHING_TO_UPDATE: 'nothing_to_update',
});

const SOURCE_LEGACY = 'legacy';

function normalizeDocNum(sapDocNum) {
  if (typeof sapDocNum === 'number') {
    return Number.isFinite(sapDocNum) && sapDocNum !== 0 ? String(sapDocNum) : null;
  }
  if (typeof sapDocNum !== 'string') return null;

  const trimmed = sapDocNum.trim();
  if (!trimmed) return null;
  const numeric = Number(trimmed);
  return Number.isFinite(numeric) && numeric !== 0 ? trimmed : null;
}

/**
 * Builds the HubSpot deal properties to write for a SAP document: the target
 * dealstage (only when the stage decision says to move) and the document number
 * in the tenant-configured property.
 *
 * The number is written independently of the stage decision, so re-processing a
 * document is an idempotent re-write. It needs the document to be configured and
 * enabled and a `numberProperty`; legacy tenants never write a number. There is a
 * single property per document type: for repeated documents the last value wins.
 */
export function buildDealUpdateProperties({
  documentType,
  sapDocNum,
  stageDecision,
  config,
} = {}) {
  const properties = {};
  const wrote = { stage: false, number: false };

  if (stageDecision?.move === true && stageDecision.stageId) {
    properties.dealstage = stageDecision.stageId;
    wrote.stage = true;
  }

  const documentConfig = config?.documents?.[documentType];
  const numberProperty = documentConfig?.numberProperty;
  const docNum = normalizeDocNum(sapDocNum);

  if (
    stageDecision?.source !== SOURCE_LEGACY &&
    documentConfig?.isRequired === true &&
    typeof numberProperty === 'string' &&
    numberProperty &&
    numberProperty !== 'dealstage' &&
    docNum !== null
  ) {
    properties[numberProperty] = docNum;
    wrote.number = true;
  }

  return {
    properties,
    wrote,
    reason: wrote.stage || wrote.number
      ? UPDATE_REASONS.UPDATE_REQUIRED
      : UPDATE_REASONS.NOTHING_TO_UPDATE,
  };
}

export default { buildDealUpdateProperties, UPDATE_REASONS };
