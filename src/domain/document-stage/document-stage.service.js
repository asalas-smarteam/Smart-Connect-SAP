export const STAGE_REASONS = Object.freeze({
  STAGE_RESOLVED: 'stage_resolved',
  DOCUMENT_NOT_CONFIGURED: 'document_not_configured',
  DOCUMENT_DISABLED: 'document_disabled',
  PIPELINE_NOT_CONFIGURED: 'pipeline_not_configured',
  ALREADY_IN_TARGET_STAGE: 'already_in_target_stage',
  WOULD_MOVE_BACKWARDS: 'would_move_backwards',
  CURRENT_STAGE_UNKNOWN_ORDER: 'current_stage_unknown_order',
  LEGACY_STAGE_RESOLVED: 'legacy_stage_resolved',
  LEGACY_DISABLED: 'legacy_disabled',
});

const SOURCE_NEW = 'documentStageSync';
const SOURCE_LEGACY = 'legacy';

const noMove = (reason, source = null) => ({ move: false, stageId: null, reason, source });

function resolveLegacy(legacyConfig) {
  if (legacyConfig?.isRequired && legacyConfig?.dealstage) {
    return {
      move: true,
      stageId: String(legacyConfig.dealstage),
      reason: STAGE_REASONS.LEGACY_STAGE_RESOLVED,
      source: SOURCE_LEGACY,
    };
  }
  return noMove(STAGE_REASONS.LEGACY_DISABLED, SOURCE_LEGACY);
}

const hasOrder = (stageOrder, stageId) =>
  Number.isFinite(stageOrder?.[stageId]);

/**
 * Decides which dealstage a deal must move to for a given SAP document.
 *
 * Tenants without any `documentStageSync` document keep the legacy
 * `updateDealStage` behavior, for invoices only (no pipeline or order checks).
 * Otherwise the stage is taken from the per-document, per-pipeline config and
 * the deal never moves backwards, except for credit notes.
 */
export function resolveTargetStage({
  documentType,
  pipelineId,
  currentStageId,
  config,
  legacyConfig,
  stageOrder,
} = {}) {
  const documents = config?.documents;
  const hasNewConfig = Boolean(documents) && Object.keys(documents).length > 0;

  if (!hasNewConfig) {
    return documentType === 'invoice'
      ? resolveLegacy(legacyConfig)
      : noMove(STAGE_REASONS.DOCUMENT_NOT_CONFIGURED);
  }

  const documentConfig = documents[documentType];
  if (!documentConfig) return noMove(STAGE_REASONS.DOCUMENT_NOT_CONFIGURED);
  if (!documentConfig.isRequired) return noMove(STAGE_REASONS.DOCUMENT_DISABLED, SOURCE_NEW);

  const targetStageId = documentConfig.stages?.[pipelineId];
  if (!targetStageId) return noMove(STAGE_REASONS.PIPELINE_NOT_CONFIGURED, SOURCE_NEW);

  if (String(targetStageId) === String(currentStageId)) {
    return noMove(STAGE_REASONS.ALREADY_IN_TARGET_STAGE, SOURCE_NEW);
  }

  if (documentType !== 'creditNote') {
    if (!hasOrder(stageOrder, targetStageId) || !hasOrder(stageOrder, currentStageId)) {
      return noMove(STAGE_REASONS.CURRENT_STAGE_UNKNOWN_ORDER, SOURCE_NEW);
    }
    if (stageOrder[targetStageId] <= stageOrder[currentStageId]) {
      return noMove(STAGE_REASONS.WOULD_MOVE_BACKWARDS, SOURCE_NEW);
    }
  }

  return {
    move: true,
    stageId: String(targetStageId),
    reason: STAGE_REASONS.STAGE_RESOLVED,
    source: SOURCE_NEW,
  };
}

export default { resolveTargetStage, STAGE_REASONS };
