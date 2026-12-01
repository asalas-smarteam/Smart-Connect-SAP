import * as hubspotClient from '../hubspotClient.js';
import MongooseSapDocumentLinkRepository from '#infrastructure/database/repositories/MongooseSapDocumentLinkRepository.js';
import { getDocumentStageSyncConfig } from '#infrastructure/config/documentStageSync.config.js';
import { getUpdateDealStageConfig } from '#infrastructure/config/updateDealStage.config.js';
import {
  getDealPipelineAndStage,
  getPipelineStageOrder,
} from '#infrastructure/hubspot/dealStageInfo.client.js';
import { ProcessSapDocumentStage } from '#application/use-cases/ProcessSapDocumentStage.js';

// ClientConfig.objectType -> documentStageSync document type.
export const OBJECT_TYPE_TO_DOCUMENT_TYPE = Object.freeze({
  delivery: 'delivery',
  invoice: 'invoice',
  creditNote: 'creditNote',
  purchaseRequest: 'purchaseRequest',
});

export const UNSUPPORTED_OBJECT_TYPE = 'unsupported_object_type';

const sapDocumentLinkRepository = new MongooseSapDocumentLinkRepository();

/**
 * Thin sync handler: binds the real adapters (Mongo, HubSpot) to the
 * ProcessSapDocumentStage ports. `fetchSapDocument({ baseType, docEntry })` is the
 * injected SAP reader; without it only documents based directly on orders resolve.
 * SAP credentials are per tenant and only known at process time, so a
 * `createFetchSapDocument({ clientConfig, tenantModels })` factory can supply the
 * reader instead; when present it wins over the static `fetchSapDocument`.
 */
export function createDocumentStageHandler({
  fetchSapDocument,
  createFetchSapDocument,
  logger: defaultLogger,
} = {}) {
  async function process({ token, item, clientConfig, tenantModels, logger = defaultLogger }) {
    const documentType = OBJECT_TYPE_TO_DOCUMENT_TYPE[clientConfig?.objectType];
    if (!documentType) {
      return { status: 'skipped', reason: UNSUPPORTED_OBJECT_TYPE };
    }

    const resolvedFetchSapDocument =
      typeof createFetchSapDocument === 'function'
        ? createFetchSapDocument({ clientConfig, tenantModels })
        : fetchSapDocument;

    // One request per pipeline within a single process call.
    const stageOrderCache = new Map();

    const useCase = new ProcessSapDocumentStage({
      findOrderLink: ({ sapDocEntry }) =>
        sapDocumentLinkRepository.findByOrderDocEntry({
          SapDocumentLink: tenantModels?.SapDocumentLink,
          hubspotCredentialId: clientConfig?.hubspotCredentialId,
          sapDocEntry,
        }),
      fetchSapDocument: resolvedFetchSapDocument ?? (async () => null),
      getDocumentStageConfig: () => getDocumentStageSyncConfig({ tenantModels }),
      getLegacyStageConfig: () => getUpdateDealStageConfig({ tenantModels }),
      getDealPipelineAndStage: (dealId) => getDealPipelineAndStage(token, dealId),
      getPipelineStageOrder: (pipelineId) =>
        getPipelineStageOrder(token, pipelineId, stageOrderCache),
      updateDeal: (dealId, payload) => hubspotClient.updateDeal(token, dealId, payload),
      logger: logger ?? console,
    });

    return useCase.execute({ documentType, document: item?.rawSapData });
  }

  return { process };
}

export default { createDocumentStageHandler, OBJECT_TYPE_TO_DOCUMENT_TYPE };
