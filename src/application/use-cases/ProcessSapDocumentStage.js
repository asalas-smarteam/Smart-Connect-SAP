import {
  isCancellationDocument,
  resolveOrderDocEntries,
} from '#domain/document-lineage/document-lineage.service.js';
import { resolveTargetStage } from '#domain/document-stage/document-stage.service.js';
import { buildDealUpdateProperties } from '#domain/document-stage/document-update.service.js';

// Stable codes: they travel to logs and sync results, so renaming them breaks
// the reading of historical runs. T2/T3 reason codes are passed through as is.
export const DOCUMENT_STAGE_SKIP_REASONS = Object.freeze({
  CANCELLATION_DOCUMENT: 'cancellation_document',
  NO_ORDER_FOUND: 'no_order_found',
  ORDER_LINK_NOT_FOUND: 'order_link_not_found',
});

const noopLogger = {};

/**
 * Decides and applies the HubSpot update (dealstage and document number) for ONE
 * SAP document of type delivery, invoice, creditNote or purchaseRequest.
 *
 * All I/O comes through injected ports; the caller binds tenant and credentials.
 */
export class ProcessSapDocumentStage {
  constructor({
    findOrderLink,
    fetchSapDocument,
    getDocumentStageConfig,
    getLegacyStageConfig,
    getDealPipelineAndStage,
    getPipelineStageOrder,
    updateDeal,
    logger = noopLogger,
  }) {
    this.findOrderLink = findOrderLink;
    this.fetchSapDocument = fetchSapDocument;
    this.getDocumentStageConfig = getDocumentStageConfig;
    this.getLegacyStageConfig = getLegacyStageConfig;
    this.getDealPipelineAndStage = getDealPipelineAndStage;
    this.getPipelineStageOrder = getPipelineStageOrder;
    this.updateDeal = updateDeal;
    this.logger = logger;
  }

  async execute({ documentType, document }) {
    const sapDocNum = document?.DocNum ?? null;
    let dealIds = [];
    let unresolved = [];
    const results = [];
    const movedDealIds = [];

    try {
      if (isCancellationDocument(document)) {
        // Handled by a later task: a cancellation is not a normal trigger.
        this.logger.debug?.({
          msg: 'SAP document skipped by the document stage sync',
          reason: DOCUMENT_STAGE_SKIP_REASONS.CANCELLATION_DOCUMENT,
          documentType,
          sapDocNum,
        });
        return { status: 'skipped', reason: DOCUMENT_STAGE_SKIP_REASONS.CANCELLATION_DOCUMENT };
      }

      const lineage = await resolveOrderDocEntries({
        documentLines: document?.DocumentLines,
        fetchDocument: this.fetchSapDocument,
      });
      unresolved = lineage.unresolved;

      if (!lineage.orderDocEntries.length) {
        this.logger.debug?.({
          msg: 'SAP document skipped by the document stage sync',
          reason: DOCUMENT_STAGE_SKIP_REASONS.NO_ORDER_FOUND,
          documentType,
          sapDocNum,
          unresolved,
        });
        return {
          status: 'skipped',
          reason: DOCUMENT_STAGE_SKIP_REASONS.NO_ORDER_FOUND,
          dealIds: [],
          results,
          movedDealIds,
          unresolved,
        };
      }

      const resolvedDealIds = new Set();
      for (const sapDocEntry of lineage.orderDocEntries) {
        const link = await this.findOrderLink({ sapDocEntry });
        if (link?.dealId) resolvedDealIds.add(String(link.dealId));
      }
      dealIds = [...resolvedDealIds];

      if (!dealIds.length) {
        this.logger.debug?.({
          msg: 'SAP document skipped by the document stage sync',
          reason: DOCUMENT_STAGE_SKIP_REASONS.ORDER_LINK_NOT_FOUND,
          documentType,
          sapDocNum,
          orderDocEntries: lineage.orderDocEntries,
        });
        return {
          status: 'skipped',
          reason: DOCUMENT_STAGE_SKIP_REASONS.ORDER_LINK_NOT_FOUND,
          dealIds,
          results,
          movedDealIds,
          unresolved,
        };
      }

      if (dealIds.length < lineage.orderDocEntries.length) {
        // A consolidated document resolved partially is normal, not an error.
        this.logger.debug?.({
          msg: 'SAP document resolved partially by the document stage sync',
          documentType,
          sapDocNum,
          dealIdsCount: dealIds.length,
          orderDocEntriesCount: lineage.orderDocEntries.length,
        });
      }

      const config = await this.getDocumentStageConfig();
      const legacyConfig = await this.getLegacyStageConfig();
      const hasStageOrderConfig = Object.keys(config?.documents ?? {}).length > 0;

      for (const dealId of dealIds) {
        const { pipelineId, stageId } = await this.getDealPipelineAndStage(dealId);
        const stageOrder =
          hasStageOrderConfig && pipelineId ? await this.getPipelineStageOrder(pipelineId) : {};

        const stageDecision = resolveTargetStage({
          documentType,
          pipelineId,
          currentStageId: stageId,
          config,
          legacyConfig,
          stageOrder,
        });
        const { properties, wrote, reason } = buildDealUpdateProperties({
          documentType,
          sapDocNum,
          stageDecision,
          config,
        });

        if (!Object.keys(properties).length) {
          results.push({ dealId, status: 'skipped', reason: stageDecision.reason, wrote });
          continue;
        }

        await this.updateDeal(dealId, { properties });
        // Recorded as soon as HubSpot confirms, so a later failure still reports it.
        movedDealIds.push(dealId);
        results.push({ dealId, status: 'updated', reason, wrote });
      }

      const updated = results.some((entry) => entry.status === 'updated');
      this.logger.info?.({
        msg: 'Deal updated by a SAP document in the document stage sync',
        documentType,
        sapDocNum,
        dealIds,
        movedDealIds,
      });

      return updated
        ? { status: 'updated', dealIds, results, movedDealIds, unresolved }
        : {
            status: 'skipped',
            reason: results[0].reason,
            dealIds,
            results,
            movedDealIds,
            unresolved,
          };
    } catch (error) {
      this.logger.error?.({
        msg: 'Error processing a SAP document in the document stage sync',
        documentType,
        sapDocNum,
        dealIds,
        movedDealIds,
        error: error.message,
      });
      return {
        status: 'failed',
        error: error.message,
        dealIds,
        results,
        movedDealIds,
        unresolved,
      };
    }
  }
}

export default ProcessSapDocumentStage;
