import { jest } from '@jest/globals';
import { createSapDocumentReader } from '../../../src/infrastructure/sap/SapDocumentReader.js';

function build({
  clientConfig = {
    serviceLayerBaseUrl: 'https://sl.example.com',
    integrationModeId: { name: 'SERVICE_LAYER' },
  },
  credentials = [{ companyDb: 'DB1', serviceLayerBaseUrl: 'https://creds.example.com' }],
  request = jest.fn().mockResolvedValue({ DocEntry: 7, DocNum: 70, DocumentLines: [] }),
  tenantModels,
} = {}) {
  const transportFactory = jest.fn(() => ({ request }));
  const models = tenantModels ?? {
    SapCredentials: { find: () => ({ lean: async () => credentials }) },
  };
  const reader = createSapDocumentReader({ clientConfig, tenantModels: models, transportFactory });
  return { reader, request, transportFactory };
}

describe('createSapDocumentReader', () => {
  it.each([
    [13, 'Invoices'],
    [14, 'CreditNotes'],
    [15, 'DeliveryNotes'],
    [17, 'Orders'],
    [23, 'Quotations'],
    [1470000113, 'PurchaseRequests'],
  ])('maps base type %s to %s and selects the document lines without $expand', async (baseType, entity) => {
    const { reader, request } = build();

    const document = await reader({ baseType, docEntry: 7 });

    expect(document).toEqual({ DocEntry: 7, DocNum: 70, DocumentLines: [] });
    expect(request).toHaveBeenCalledWith({
      method: 'get',
      path: `/${entity}(7)`,
      query: { $select: 'DocEntry,DocNum,CancelStatus,DocumentLines' },
    });
  });

  it('merges the tenant credentials under the ClientConfig, like the sync adapter', async () => {
    const { reader, transportFactory } = build();

    await reader({ baseType: 15, docEntry: 1 });

    expect(transportFactory).toHaveBeenCalledWith({
      config: expect.objectContaining({
        companyDb: 'DB1',
        serviceLayerBaseUrl: 'https://sl.example.com',
      }),
    });
  });

  it('returns null for an unknown base type without calling SAP', async () => {
    const { reader, request } = build();

    expect(await reader({ baseType: 999, docEntry: 1 })).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('returns null when the integration mode is not SERVICE_LAYER', async () => {
    const { reader, request } = build({
      clientConfig: { serviceLayerBaseUrl: 'x', integrationModeId: { name: 'S4_ODATA' } },
    });

    expect(await reader({ baseType: 15, docEntry: 1 })).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('resolves the mode name from the tenant IntegrationMode when it is not populated', async () => {
    const { reader, request } = build({
      clientConfig: { serviceLayerBaseUrl: 'x', integrationModeId: 'mode-1' },
      tenantModels: {
        SapCredentials: { find: () => ({ lean: async () => [{ companyDb: 'DB1' }] }) },
        IntegrationMode: { findById: () => ({ lean: async () => ({ name: 'SERVICE_LAYER' }) }) },
      },
    });

    expect(await reader({ baseType: 15, docEntry: 1 })).not.toBeNull();
    expect(request).toHaveBeenCalled();
  });

  it('returns null instead of throwing when SAP fails', async () => {
    const { reader } = build({ request: jest.fn().mockRejectedValue(new Error('404')) });

    expect(await reader({ baseType: 15, docEntry: 1 })).toBeNull();
  });

  it('returns null when there are no credentials', async () => {
    const { reader, request } = build({ credentials: [] });

    expect(await reader({ baseType: 15, docEntry: 1 })).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('returns null for a non-object SAP answer', async () => {
    const { reader } = build({ request: jest.fn().mockResolvedValue(undefined) });

    expect(await reader({ baseType: 15, docEntry: 1 })).toBeNull();
  });
});
