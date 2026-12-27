import { jest } from '@jest/globals';

const mockAxios = jest.fn();

jest.unstable_mockModule('axios', () => ({ default: mockAxios }));
jest.unstable_mockModule('../../../src/infrastructure/logger/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const { S4GatewayTransport } = await import(
  '../../../src/infrastructure/sap/transport/S4GatewayTransport.js'
);

const config = {
  serviceLayerBaseUrl: 'https://s4.example.com:44300/',
  serviceLayerUsername: 'INTEGRATION',
  serviceLayerPassword: 'secret',
};
const ETAG = `W/"datetimeoffset'2024-12-12T17%3A24%3A01.0378080Z'"`;

describe('S4GatewayTransport returnEtag', () => {
  beforeEach(() => jest.clearAllMocks());

  it('keeps returning the bare body when returnEtag is not asked for', async () => {
    mockAxios.mockResolvedValueOnce({
      data: { d: { SalesQuotation: '8808', __metadata: { etag: ETAG } } },
      headers: { etag: ETAG },
    });

    const result = await new S4GatewayTransport({ config }).request({
      path: "/API_SALES_QUOTATION_SRV/A_SalesQuotation('8808')",
    });

    expect(result).toEqual({ SalesQuotation: '8808' });
  });

  it('returns { data, etag } from the ETag response header', async () => {
    mockAxios.mockResolvedValueOnce({
      data: { d: { SalesQuotation: '8808' } },
      headers: { etag: ETAG },
    });

    const result = await new S4GatewayTransport({ config }).request({
      path: "/API_SALES_QUOTATION_SRV/A_SalesQuotation('8808')",
      returnEtag: true,
    });

    expect(result).toEqual({ data: { SalesQuotation: '8808' }, etag: ETAG });
  });

  it('falls back to d.__metadata.etag, and to null when SAP sends none', async () => {
    const transport = new S4GatewayTransport({ config });
    mockAxios.mockResolvedValueOnce({
      data: { d: { SalesQuotation: '8808', __metadata: { etag: ETAG } } },
      headers: {},
    });
    mockAxios.mockResolvedValueOnce({ data: { d: { SalesQuotation: '8808' } }, headers: {} });

    const fromBody = await transport.request({ path: '/S/A', returnEtag: true });
    const none = await transport.request({ path: '/S/A', returnEtag: true });

    expect(fromBody.etag).toBe(ETAG);
    expect(none.etag).toBeNull();
  });

  it('sends the If-Match header given on a DELETE', async () => {
    const transport = new S4GatewayTransport({ config });
    mockAxios
      .mockResolvedValueOnce({ data: {}, headers: { 'x-csrf-token': 'tok' } })
      .mockResolvedValueOnce({ data: '', headers: {} });

    await transport.request({
      method: 'delete',
      path: "/API_SALES_QUOTATION_SRV/A_SalesQuotation('8808')",
      headers: { 'If-Match': ETAG },
    });

    expect(mockAxios.mock.calls[1][0]).toMatchObject({
      method: 'delete',
      headers: expect.objectContaining({ 'If-Match': ETAG, 'x-csrf-token': 'tok' }),
    });
  });
});
