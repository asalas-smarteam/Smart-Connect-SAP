import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import SendMappedItemsToHubspot from '#application/use-cases/SendMappedItemsToHubspot.js';
import ProcessCrmObjectBatches from '#application/use-cases/ProcessCrmObjectBatches.js';
import SyncCompanyContactsInBatches from '#application/use-cases/SyncCompanyContactsInBatches.js';
import FieldMappingService from '#application/services/field-mapping.service.js';
import hubspotCrmBatchAdapter from '#infrastructure/hubspot/hubspot-crm-batch.adapter.js';
import { getConfiguredFindProperty } from '#infrastructure/hubspot/handlers/utils/searchCriteria.utils.js';
import { generateFallbackEmail } from '#infrastructure/hubspot/utils/email.utils.js';
import TenantFieldMappingRepository from '#infrastructure/database/repositories/TenantFieldMappingRepository.js';
import DynamicDescriptionConfigRepository from '#infrastructure/config/DynamicDescriptionConfigRepository.js';
import BypassEmailConfigRepository from '#infrastructure/config/BypassEmailConfigRepository.js';
import MappingFallbackConfigRepository from '#infrastructure/config/MappingFallbackConfigRepository.js';
import PhoneNormalizationConfigRepository from '#infrastructure/config/PhoneNormalizationConfigRepository.js';
import OwnerDirectoryRepository from '#infrastructure/database/repositories/OwnerDirectoryRepository.js';
import MongooseSyncWarningRepository from '#infrastructure/database/repositories/MongooseSyncWarningRepository.js';
import MongooseSyncReportRepository from '#infrastructure/database/repositories/MongooseSyncReportRepository.js';
import MainDataInUpdateConfigRepository from '#infrastructure/config/MainDataInUpdateConfigRepository.js';
import associationRegistryService from '#infrastructure/hubspot/associationRegistryService.js';
import companyHandler from '#infrastructure/hubspot/handlers/company.handler.js';
import contactHandler from '#infrastructure/hubspot/handlers/contact.handler.js';
import dealHandler from '#infrastructure/hubspot/handlers/deal.handler.js';
import { createDocumentStageHandler } from '#infrastructure/hubspot/handlers/documentStage.handler.js';
import invoiceHandler from '#infrastructure/hubspot/handlers/invoice.handler.js';
import productHandler from '#infrastructure/hubspot/handlers/product.handler.js';
import hubspotAuthService from '#infrastructure/hubspot/hubspotAuthService.js';
import * as hubspotClient from '#infrastructure/hubspot/hubspotClient.js';
import { getDocumentStageSyncConfig } from '#infrastructure/config/documentStageSync.config.js';
import { createSapDocumentReader } from '#infrastructure/sap/SapDocumentReader.js';
import sapSyncAdapter from '#infrastructure/hubspot/sapSyncAdapter.js';
import logger from '#infrastructure/logger/logger.js';
import { buildHandleHubspotAssociations } from './hubspot-associations.composition.js';

const validationFailuresFile = path.resolve(
  process.cwd(),
  'logs',
  'hubspot-validation-failures.txt'
);

export const validationFailureWriter = {
  async write(line) {
    try {
      await mkdir(path.dirname(validationFailuresFile), { recursive: true });
      await appendFile(validationFailuresFile, line, 'utf8');
    } catch (error) {
      console.error('appendValidationFailureLine error:', error);
    }
  },
};

// True when the tenant configured at least one documentStageSync document. Invoices
// only use the stage handler then; every other tenant keeps the legacy invoice handler.
export async function documentStageGate({ tenantModels }) {
  const { documents } = await getDocumentStageSyncConfig({ tenantModels });
  return Object.keys(documents ?? {}).length > 0;
}

export function buildSendMappedItemsToHubspot() {
  const handleHubspotAssociations = buildHandleHubspotAssociations();

  // Second tier only: the tenant's configured defaultFindHubspot property, used
  // when the identity property below matches nothing. Never the primary key.
  const findPropertyResolver = ({ tenantModels }) => getConfiguredFindProperty({ tenantModels });

  const syncCompanyContactsInBatches = new SyncCompanyContactsInBatches({
    crmBatchClient: hubspotCrmBatchAdapter,
    contactHandler,
    associationRegistry: associationRegistryService,
    fieldMappingService: new FieldMappingService({
      fieldMappingRepository: new TenantFieldMappingRepository(),
      dynamicDescriptionConfigRepository: new DynamicDescriptionConfigRepository(),
      mappingFallbackConfigRepository: new MappingFallbackConfigRepository(),
      phoneNormalizationConfigRepository: new PhoneNormalizationConfigRepository(),
      ownerDirectoryRepository: new OwnerDirectoryRepository(),
    }),
    fallbackEmailGenerator: generateFallbackEmail,
    // Company child contacts are keyed by their own SAP internal code; the
    // tenant's defaultFindHubspot property is only the second tier.
    identityProperty: 'internalcode',
    findPropertyResolver,
    bypassEmailConfigRepository: new BypassEmailConfigRepository(),
    syncWarningRepository: new MongooseSyncWarningRepository(),
    syncReportRepository: new MongooseSyncReportRepository(),
    logger,
  });

  const crmBatchProcessor = new ProcessCrmObjectBatches({
    crmBatchClient: hubspotCrmBatchAdapter,
    associationRegistry: associationRegistryService,
    sapHubspotIdUpdater: sapSyncAdapter,
    validationFailureWriter,
    // idsap is the key between SAP and HubSpot for main records.
    identityProperty: 'idsap',
    findPropertyResolver,
    fetchFallbackAssociations: ({ clientConfig, objectType }) =>
      handleHubspotAssociations.fetchAssociationsIfNeeded(clientConfig, objectType),
    syncCompanyContactsInBatches,
    syncWarningRepository: new MongooseSyncWarningRepository(),
    logger,
  });

  return new SendMappedItemsToHubspot({
    tokenProvider: hubspotAuthService,
    productBatchClient: hubspotClient,
    associationRegistry: associationRegistryService,
    associationHandler: {
      handleAssociations: (input) => handleHubspotAssociations.execute(input),
    },
    sapHubspotIdUpdater: sapSyncAdapter,
    validationFailureWriter,
    crmBatchProcessor,
    mainDataInUpdateConfigRepository: new MainDataInUpdateConfigRepository(),
    bypassEmailConfigRepository: new BypassEmailConfigRepository(),
    syncWarningRepository: new MongooseSyncWarningRepository(),
    documentStageGate,
    logger,
    handlers: {
      contact: contactHandler,
      company: companyHandler,
      deal: dealHandler,
      product: productHandler,
      invoice: invoiceHandler,
      documentStage: createDocumentStageHandler({
        createFetchSapDocument: ({ clientConfig, tenantModels }) =>
          createSapDocumentReader({ clientConfig, tenantModels }),
        logger,
      }),
    },
  });
}

export default buildSendMappedItemsToHubspot;
