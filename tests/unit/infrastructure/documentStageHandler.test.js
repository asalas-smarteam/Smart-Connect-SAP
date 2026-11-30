import { jest } from '@jest/globals';

const mockUpdateDeal = jest.fn();
const mockFindByOrderDocEntry = jest.fn();
const mockGetDocumentStageSyncConfig = jest.fn();
const mockGetUpdateDealStageConfig = jest.fn();
const mockHubspotGet = jest.fn();

jest.unstable_mockModule('../../../src/infrastructure/hubspot/hubspotClient.js', () => ({
  updateDeal: mockUpdateDeal,
  hubspotGet: mockHubspotGet,
}));

jest.unstable_mockModule(
  '../../../src/infrastructure/database/repositories/MongooseSapDocumentLinkRepository.js',
  () => ({
    default: class {
      findByOrderDocEntry(...args) {
        return mockFindByOrderDocEntry(...args);
      }
    },
  })
);

jest.unstable_mockModule('../../../src/infrastructure/config/documentStageSync.config.js', () => ({
  getDocumentStageSyncConfig: mockGetDocumentStageSyncConfig,
}));

jest.unstable_mockModule('../../../src/infrastructure/config/updateDealStage.config.js', () => ({
  getUpdateDealStageConfig: mockGetUpdateDealStageConfig,
}));

const { createDocumentStageHandler, OBJECT_TYPE_TO_DOCUMENT_TYPE } = await import(
  '../../../src/infrastructure/hubspot/handlers/documentStage.handler.js'
);

const tenantModels = { SapDocumentLink: {}, Configuration: {} };
const clientConfig = { hubspotCredentialId: 'cred-1', objectType: 'delivery' };
const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

const CONFIG = {
  documents: {
    delivery: { isRequired: true, stages: { p1: '2' }, numberProperty: 'delivery_number' },
    invoice: { isRequired: true, stages: { p1: '3' }, numberProperty: 'invoice_number' },
  },
};

const item = (lines, DocNum = 55) => ({ rawSapData: { DocNum, DocumentLines: lines } });

describe('documentStage.handler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetDocumentStageSyncConfig.mockResolvedValue(CONFIG);
    mockGetUpdateDealStageConfig.mockResolvedValue({ isRequired: false, dealstage: null });
    mockHubspotGet.mockImplementation(async (_token, path) =>
      path.startsWith('/crm/v3/pipelines/deals/')
        ? {
            results: [
              { id: '1', displayOrder: 0 },
              { id: '2', displayOrder: 1 },
              { id: '3', displayOrder: 2 },
            ],
          }
        : { properties: { pipeline: 'p1', dealstage: '1' } }
    );
    mockFindByOrderDocEntry.mockImplementation(async ({ sapDocEntry }) =>
      sapDocEntry === 100 ? { dealId: 'deal-1' } : sapDocEntry === 101 ? { dealId: 'deal-2' } : null
    );
    mockUpdateDeal.mockResolvedValue({});
  });

  it('maps the supported object types', () => {
    expect(OBJECT_TYPE_TO_DOCUMENT_TYPE).toEqual({
      delivery: 'delivery',
      invoice: 'invoice',
      creditNote: 'creditNote',
      purchaseRequest: 'purchaseRequest',
    });
  });

  it('skips an unsupported object type', async () => {
    const { process } = createDocumentStageHandler({ logger });
    const result = await process({
      token: 't',
      item: item([{ BaseType: 17, BaseEntry: 100 }]),
      clientConfig: { ...clientConfig, objectType: 'order' },
      tenantModels,
    });
    expect(result).toEqual({ status: 'skipped', reason: 'unsupported_object_type' });
    expect(mockUpdateDeal).not.toHaveBeenCalled();
  });

  it('binds the ports and calls updateDeal with the token and payload', async () => {
    const { process } = createDocumentStageHandler({ logger });
    const result = await process({
      token: 'tok',
      item: item([{ BaseType: 17, BaseEntry: 100 }]),
      clientConfig,
      tenantModels,
    });

    expect(mockFindByOrderDocEntry).toHaveBeenCalledWith({
      SapDocumentLink: tenantModels.SapDocumentLink,
      hubspotCredentialId: 'cred-1',
      sapDocEntry: 100,
    });
    expect(mockGetDocumentStageSyncConfig).toHaveBeenCalledWith({ tenantModels });
    expect(mockHubspotGet).toHaveBeenCalledWith('tok', '/crm/v3/objects/deals/deal-1', {
      properties: 'pipeline,dealstage',
    });
    expect(mockUpdateDeal).toHaveBeenCalledWith('tok', 'deal-1', {
      properties: { dealstage: '2', delivery_number: '55' },
    });
    expect(result.status).toBe('updated');
  });

  it('requests the pipeline stage order once per pipeline in a process call', async () => {
    const { process } = createDocumentStageHandler({ logger });
    await process({
      token: 'tok',
      item: item([
        { BaseType: 17, BaseEntry: 100 },
        { BaseType: 17, BaseEntry: 101 },
      ]),
      clientConfig,
      tenantModels,
    });
    const pipelineCalls = mockHubspotGet.mock.calls.filter(([, path]) =>
      path.startsWith('/crm/v3/pipelines/deals/')
    );
    expect(pipelineCalls).toEqual([['tok', '/crm/v3/pipelines/deals/p1']]);
    expect(mockUpdateDeal).toHaveBeenCalledTimes(2);
  });

  it('does not share the order cache between process calls', async () => {
    const { process } = createDocumentStageHandler({ logger });
    const args = {
      token: 'tok',
      item: item([{ BaseType: 17, BaseEntry: 100 }]),
      clientConfig,
      tenantModels,
    };
    await process(args);
    await process(args);
    const pipelineCalls = mockHubspotGet.mock.calls.filter(([, path]) =>
      path.startsWith('/crm/v3/pipelines/deals/')
    );
    expect(pipelineCalls).toHaveLength(2);
  });

  it('works without fetchSapDocument when all lines are base 17', async () => {
    const { process } = createDocumentStageHandler({ logger });
    const result = await process({
      token: 'tok',
      item: item([{ BaseType: 17, BaseEntry: 100 }]),
      clientConfig,
      tenantModels,
    });
    expect(result.status).toBe('updated');
  });

  it('reports unresolved bases instead of throwing when fetchSapDocument is missing', async () => {
    const { process } = createDocumentStageHandler({ logger });
    const result = await process({
      token: 'tok',
      item: item([{ BaseType: 15, BaseEntry: 9 }]),
      clientConfig: { ...clientConfig, objectType: 'invoice' },
      tenantModels,
    });
    expect(result).toMatchObject({ status: 'skipped', reason: 'no_order_found' });
    expect(result.unresolved).toEqual([expect.objectContaining({ baseType: 15, baseEntry: 9 })]);
  });

  it('uses the injected fetchSapDocument to walk to the order', async () => {
    const fetchSapDocument = jest.fn(async () => ({ DocumentLines: [{ BaseType: 17, BaseEntry: 100 }] }));
    const { process } = createDocumentStageHandler({ fetchSapDocument, logger });
    const result = await process({
      token: 'tok',
      item: item([{ BaseType: 15, BaseEntry: 9 }], 901),
      clientConfig: { ...clientConfig, objectType: 'invoice' },
      tenantModels,
    });
    expect(fetchSapDocument).toHaveBeenCalledWith({ baseType: 15, docEntry: 9 });
    expect(mockUpdateDeal).toHaveBeenCalledWith('tok', 'deal-1', {
      properties: { dealstage: '3', invoice_number: '901' },
    });
    expect(result.status).toBe('updated');
  });

  it('builds the SAP reader per process call from the factory with the tenant context', async () => {
    const reader = jest.fn(async () => ({ DocumentLines: [{ BaseType: 17, BaseEntry: 100 }] }));
    const createFetchSapDocument = jest.fn(() => reader);
    const { process } = createDocumentStageHandler({ createFetchSapDocument, logger });
    const config = { ...clientConfig, objectType: 'invoice' };

    const result = await process({
      token: 'tok',
      item: item([{ BaseType: 15, BaseEntry: 9 }], 902),
      clientConfig: config,
      tenantModels,
    });

    expect(createFetchSapDocument).toHaveBeenCalledWith({ clientConfig: config, tenantModels });
    expect(reader).toHaveBeenCalledWith({ baseType: 15, docEntry: 9 });
    expect(result.status).toBe('updated');
  });

  it('prefers the factory over a static fetchSapDocument', async () => {
    const fetchSapDocument = jest.fn(async () => null);
    const reader = jest.fn(async () => ({ DocumentLines: [{ BaseType: 17, BaseEntry: 100 }] }));
    const { process } = createDocumentStageHandler({
      fetchSapDocument,
      createFetchSapDocument: () => reader,
      logger,
    });

    await process({
      token: 'tok',
      item: item([{ BaseType: 15, BaseEntry: 9 }]),
      clientConfig,
      tenantModels,
    });

    expect(reader).toHaveBeenCalled();
    expect(fetchSapDocument).not.toHaveBeenCalled();
  });
});
