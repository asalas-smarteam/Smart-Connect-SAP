import logger from '../logger/logger.js';
import { B1ServiceLayerTransport } from './transport/B1ServiceLayerTransport.js';

// SAP BaseType (object code) -> Service Layer entity set.
const ENTITY_BY_BASE_TYPE = Object.freeze({
  13: 'Invoices',
  14: 'CreditNotes',
  15: 'DeliveryNotes',
  17: 'Orders',
  23: 'Quotations',
  1470000113: 'PurchaseRequests',
});

// This Service Layer rejects $expand=DocumentLines; the lines come through $select.
const DOCUMENT_SELECT = 'DocEntry,DocNum,CancelStatus,DocumentLines';

const SERVICE_LAYER_MODE = 'SERVICE_LAYER';

async function resolveModeName(clientConfig, tenantModels) {
  const populated = clientConfig?.integrationModeId?.name || clientConfig?.integrationModeName;
  if (populated) return populated;

  const modeId = clientConfig?.integrationModeId;
  if (!modeId || !tenantModels?.IntegrationMode?.findById) return null;

  const mode = await tenantModels.IntegrationMode.findById(modeId).lean();
  return mode?.name ?? null;
}

/**
 * Builds the single-document SAP reader the document stage lineage walk needs.
 * Credentials are per tenant, so the reader is created per ClientConfig. It never
 * throws: any failure resolves to null and the caller records the document as
 * unresolved.
 */
export function createSapDocumentReader({
  clientConfig,
  tenantModels,
  transportFactory = ({ config }) => new B1ServiceLayerTransport({ config }),
}) {
  let transportPromise = null;

  async function getTransport() {
    if (!transportPromise) {
      transportPromise = (async () => {
        if ((await resolveModeName(clientConfig, tenantModels)) !== SERVICE_LAYER_MODE) {
          return null;
        }

        const credentials = await tenantModels?.SapCredentials?.find().lean();
        if (!credentials?.length) return null;

        const plainConfig =
          typeof clientConfig?.toObject === 'function' ? clientConfig.toObject() : clientConfig;
        return transportFactory({ config: { ...credentials[0], ...plainConfig } });
      })();
    }
    return transportPromise;
  }

  return async function readSapDocument({ baseType, docEntry }) {
    const entity = ENTITY_BY_BASE_TYPE[Number(baseType)];
    if (!entity || docEntry === null || docEntry === undefined) return null;

    try {
      const transport = await getTransport();
      if (!transport) return null;

      const document = await transport.request({
        method: 'get',
        path: `/${entity}(${Number(docEntry)})`,
        query: { $select: DOCUMENT_SELECT },
      });

      return document && typeof document === 'object' && !Array.isArray(document) ? document : null;
    } catch (error) {
      logger.warn?.('SAP document read failed', { entity, docEntry, error: error.message });
      return null;
    }
  };
}

export default createSapDocumentReader;
