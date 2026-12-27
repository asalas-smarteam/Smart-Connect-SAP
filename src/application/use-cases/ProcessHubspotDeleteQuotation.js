import { resolveErrorMessageText } from '#application/services/error-message.service.js';
import {
  buildDeleteConflictNote,
  buildDeleteInProgressNote,
  buildDeleteRejectedNote,
  buildNoQuotationToDeleteNote,
  buildQuotationDeletedNote,
  buildSapUnavailableNote,
} from '#domain/webhooks/deleteQuotationNote.service.js';
import { isSapUnavailableError } from '#domain/warehouses/stock-notice.service.js';
import { SAP_FLAVORS } from '#domain/sap/sap-flavor.constants.js';
import { PermanentWebhookError } from '#shared/errors/index.js';
import { toNonEmptyString } from '#shared/utils/string.utils.js';
import { createNoopSapCallRecorder } from '../services/sap-call-audit.service.js';
import { resolveEventPayload } from '../services/webhook-payload.service.js';
import { createDocumentAuditTrail } from './webhookQuotationSupport.js';

const HTTP_PRECONDITION_FAILED = 412;

function createDefaultSalesDocumentStrategyFactory() {
  throw new Error(
    'ProcessHubspotDeleteQuotation cannot build the S/4 strategy by default: inject createSalesDocumentStrategy from the composition (webhook-processing.composition.js)'
  );
}

// The quotation number the link keeps as text (it can be alphanumeric), or the numeric DocEntry of
// links created before that field existed. The number ALWAYS comes from the link, never from HubSpot.
function resolveLinkedQuotationNumber(link, dealId) {
  const documentNumber = toNonEmptyString(link?.sapDocumentNumber);
  if (documentNumber) {
    return documentNumber;
  }

  const entry = toNonEmptyString(link?.sapDocEntry);
  if (entry !== null && Number.isFinite(Number(entry))) {
    return entry;
  }

  throw new PermanentWebhookError(
    `The SAP document link of deal ${dealId} has no quotation number (legacy link): backfill its sapDocumentNumber field to delete the S/4 quotation`
  );
}

// `failureNote` / `revertStage` are read by the batch failure notifier: the note is written ONCE,
// only when the event reaches its final state, so a retried attempt never adds a second note.
// Deleting a quotation is not a reason to move the deal back a stage.
function withFailureNote(error, failureNote) {
  error.failureNote = failureNote;
  error.revertStage = false;
  return error;
}

// Deciding what a SAP failure means for the seller. NOTHING is touched on any of these paths: the
// link and the deal properties stay as they were because the quotation is still alive in SAP.
//   - 412 (the ETag no longer matches): changed in between, retryable, never forced with `*`;
//   - no answer (timeout, connection error, 5xx): retryable, outage note after the last retry;
//   - any other HTTP 4xx: SAP rejected it, permanent, SAP's own message is shown;
//   - anything else (not an HTTP answer, not an outage): left as is, the generic failure path.
function classifyDeleteFailure(error, documentNumber) {
  const status = Number(error?.response?.status);

  if (status === HTTP_PRECONDITION_FAILED) {
    return withFailureNote(error, buildDeleteConflictNote({ documentNumber }));
  }

  if (isSapUnavailableError(error)) {
    return withFailureNote(error, buildSapUnavailableNote());
  }

  if (Number.isFinite(status) && status >= 400 && status < 500) {
    const message = resolveErrorMessageText(error);
    const rejection = new PermanentWebhookError(message);
    rejection.cause = error;
    return withFailureNote(
      rejection,
      buildDeleteRejectedNote({ documentNumber, sapMessage: message })
    );
  }

  return error;
}

// Deletes the S/4 quotation linked to a deal, on request of the `deleteQuotation` webhook event.
//
// Off by default: `s4SalesDocument.deleteQuotation.enabled` must be true, and the tenant must be
// S/4 (Business One never reaches this code). The quotation deleted is ONLY the one in
// SapDocumentLinks for the deal, never a number sent by HubSpot.
//
// Order of the steps after SAP confirmed the deletion (or said the quotation was already gone):
//   1. clear the quotation properties of the deal;
//   2. release the completed createQuotation event(s), so the deal can create another quotation;
//   3. delete the link, LAST.
// The link is the marker of "there is something to finish": a failure in 1-3 retries the whole
// event, SAP answers "gone", and the remaining steps run again (all of them are idempotent). Freeing
// the link first would leave a retry with "nothing to delete" and a creation that stays blocked.
export class ProcessHubspotDeleteQuotation {
  constructor({
    runtimeRepository,
    sapDocumentLinkRepository,
    dealQuotationEventRepository,
    hubspotWebhookAdapter,
    salesDocumentStrategyFactory = createDefaultSalesDocumentStrategyFactory,
    salesDocumentConfigRepository = { getSalesDocumentConfig: async () => ({}) },
    buildWebhookSyncErrorEntry,
    buildErrorResponseSnapshot,
    buildWebhookSapAudit,
    createSapCallRecorder = createNoopSapCallRecorder,
    logger = { warn: () => {}, info: () => {} },
    now = () => new Date(),
  }) {
    this.runtimeRepository = runtimeRepository;
    this.sapDocumentLinkRepository = sapDocumentLinkRepository;
    this.dealQuotationEventRepository = dealQuotationEventRepository;
    this.hubspotWebhookAdapter = hubspotWebhookAdapter;
    this.salesDocumentStrategyFactory = salesDocumentStrategyFactory;
    this.salesDocumentConfigRepository = salesDocumentConfigRepository;
    this.buildWebhookSyncErrorEntry = buildWebhookSyncErrorEntry;
    this.buildErrorResponseSnapshot = buildErrorResponseSnapshot;
    this.buildWebhookSapAudit = buildWebhookSapAudit;
    this.createSapCallRecorder = createSapCallRecorder;
    this.logger = logger;
    this.now = now;
  }

  async execute({ event, tenantModels, tenantId, tenantKey, portalId }) {
    const { payload, deal } = resolveEventPayload(event);
    const SapDocumentLink = tenantModels?.SapDocumentLink;
    const dealId = toNonEmptyString(deal?.hs_object_id);
    const sapCallRecorder = this.createSapCallRecorder();
    const auditTrail = createDocumentAuditTrail(payload, 'quotation', sapCallRecorder.calls);

    try {
      const context = await this.runtimeRepository.resolveRuntimeContext({
        tenantModels,
        payload,
        tenantId,
        tenantKey,
        portalId,
      });
      const { mappings, sapConfig, hubspotCredentials } = context;

      if (context.sapFlavor !== SAP_FLAVORS.S4) {
        throw new PermanentWebhookError('deleteQuotation is only available for S/4 tenants');
      }

      const salesDocumentConfig = await this.salesDocumentConfigRepository
        .getSalesDocumentConfig({ tenantModels });
      if (salesDocumentConfig?.deleteQuotation?.enabled !== true) {
        throw new PermanentWebhookError('deleteQuotation is not enabled for this tenant');
      }

      const link = await this.sapDocumentLinkRepository.findByDeal({
        SapDocumentLink,
        hubspotCredentialId: hubspotCredentials._id,
        dealId,
        documentType: 'quotation',
      });

      if (!link) {
        auditTrail.skipped = { reason: 'no_linked_quotation' };

        return {
          cardCode: null,
          docEntry: null,
          docNum: null,
          dealId,
          deleted: false,
          dealNote: buildNoQuotationToDeleteNote(),
          sapAudit: this.buildWebhookSapAudit(auditTrail),
        };
      }

      const documentNumber = resolveLinkedQuotationNumber(link, dealId);

      // A create/update of the same deal that is still running must finish first: deleting under it
      // would make the create re-link a quotation that is gone, or the update patch a deleted one.
      const inFlight = await this.dealQuotationEventRepository.findInFlightQuotationEvent({
        WebhookEvent: tenantModels?.WebhookEvent,
        dealId,
        excludeEventId: event?._id,
      });
      if (inFlight) {
        throw withFailureNote(
          new Error(
            `A ${inFlight.eventType} event of deal ${dealId} is still ${inFlight.status}; the quotation is not deleted until it finishes`
          ),
          buildDeleteInProgressNote()
        );
      }

      const { salesDocumentAdapter } = this.salesDocumentStrategyFactory({
        sapFlavor: context.sapFlavor,
        sapConfig,
        sapCallRecorder,
        deps: {
          runtimeRepository: this.runtimeRepository,
          salesDocumentConfigRepository: this.salesDocumentConfigRepository,
          logger: this.logger,
        },
      });

      auditTrail.payload_SAP.quotation = { delete: documentNumber };

      let outcome;
      try {
        outcome = await salesDocumentAdapter.deleteQuotation({ quotationId: documentNumber });
      } catch (error) {
        throw classifyDeleteFailure(error, documentNumber);
      }

      const deletedAt = this.now().toISOString();
      auditTrail.response_SAP.quotation = {
        deleted: outcome?.deleted === true,
        alreadyGone: outcome?.alreadyGone === true,
        documentNumber,
        deletedAt,
      };

      const hubspotResponse = await this.hubspotWebhookAdapter.clearQuotationReference({
        tenantModels,
        hubspotCredentials,
        payload,
        dealMappings: mappings?.dealMappings,
      });
      auditTrail.response_hubspot = { deal: hubspotResponse ?? null, company: null, contact: null };

      await this.dealQuotationEventRepository.releaseCreations({
        WebhookEvent: tenantModels?.WebhookEvent,
        dealId,
        documentNumber,
        deletedAt,
        deleteEventId: event?._id,
      });
      await this.sapDocumentLinkRepository.deleteById({ SapDocumentLink, id: link._id });

      this.logger.info?.({
        msg: 'S/4 quotation deleted for deal',
        dealId,
        documentNumber,
        alreadyGone: outcome?.alreadyGone === true,
      });

      return {
        cardCode: link.cardCode,
        docEntry: link.sapDocEntry,
        docNum: link.sapDocNum,
        documentNumber,
        dealId,
        deleted: true,
        alreadyGone: outcome?.alreadyGone === true,
        dealNote: buildQuotationDeletedNote({ documentNumber }),
        sapAudit: this.buildWebhookSapAudit(auditTrail),
      };
    } catch (error) {
      try {
        error.sapAudit = this.buildWebhookSapAudit(auditTrail);
      } catch {
        error.sapAudit = null;
      }

      error.syncLogWebhookErrors = [
        this.buildWebhookSyncErrorEntry({
          payloadHubspot: auditTrail.payload_Hubspot,
          payloadSap: auditTrail.payload_SAP,
          responseHubspot: auditTrail.response_hubspot,
          responseSap: {
            ...auditTrail.response_SAP,
            error: this.buildErrorResponseSnapshot(error),
          },
        }),
      ];

      throw error;
    }
  }
}

export default ProcessHubspotDeleteQuotation;
