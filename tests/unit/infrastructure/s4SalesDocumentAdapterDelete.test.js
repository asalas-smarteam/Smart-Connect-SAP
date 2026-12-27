import { jest } from '@jest/globals';
import {
  S4SalesDocumentAdapter,
  isQuotationEntityNotFound,
} from '../../../src/infrastructure/sap/salesDocuments/S4SalesDocumentAdapter.js';

const ETAG = `W/"datetimeoffset'2024-12-12T17%3A24%3A01.0378080Z'"`;

function httpError(status, data) {
  const error = new Error(`Request failed with status code ${status}`);
  error.response = { status, data };
  return error;
}

const odataNotFound = httpError(404, { error: { code: '/IWBEP/CM_MGW_RT/020', message: { value: 'not found' } } });

function build(request) {
  const transport = { request: jest.fn(request) };
  return { transport, adapter: new S4SalesDocumentAdapter({ transport }) };
}

describe('S4SalesDocumentAdapter.deleteQuotation', () => {
  it('reads the ETag, then DELETEs the entity with If-Match set to that same ETag', async () => {
    const { transport, adapter } = build(async ({ method }) => (
      method === 'get' ? { data: { SalesQuotation: '8808' }, etag: ETAG } : undefined
    ));

    await expect(adapter.deleteQuotation({ quotationId: '8808' }))
      .resolves.toEqual({ deleted: true, alreadyGone: false });

    expect(transport.request).toHaveBeenNthCalledWith(1, {
      method: 'get',
      path: "/API_SALES_QUOTATION_SRV/A_SalesQuotation('8808')",
      returnEtag: true,
    });
    expect(transport.request).toHaveBeenNthCalledWith(2, {
      method: 'delete',
      path: "/API_SALES_QUOTATION_SRV/A_SalesQuotation('8808')",
      headers: { 'If-Match': ETAG },
    });
  });

  it('escapes the key of an alphanumeric quotation number', async () => {
    const { transport, adapter } = build(async ({ method }) => (method === 'get' ? { etag: ETAG } : undefined));

    await adapter.deleteQuotation({ quotationId: "AB'1" });

    expect(transport.request.mock.calls[1][0].path).toBe("/API_SALES_QUOTATION_SRV/A_SalesQuotation('AB''1')");
  });

  it('resolves "already gone" when the entity GET is an OData 404, without a DELETE', async () => {
    const { transport, adapter } = build(async () => { throw odataNotFound; });

    await expect(adapter.deleteQuotation({ quotationId: '8808' }))
      .resolves.toEqual({ deleted: false, alreadyGone: true });

    expect(transport.request).toHaveBeenCalledTimes(1);
  });

  it('resolves "already gone" when the entity disappears between the read and the DELETE', async () => {
    const { adapter } = build(async ({ method }) => {
      if (method === 'get') {
        return { etag: ETAG };
      }
      throw odataNotFound;
    });

    await expect(adapter.deleteQuotation({ quotationId: '8808' }))
      .resolves.toEqual({ deleted: false, alreadyGone: true });
  });

  it.each([
    ['an HTML 404 (wrong service path)', httpError(404, '<html>ICF service not found</html>')],
    ['a 404 with no body', httpError(404, undefined)],
    ['a 404 whose error has no code', httpError(404, { error: { message: 'x' } })],
  ])('%s is a failure, never "gone"', async (_name, error) => {
    const { transport, adapter } = build(async () => { throw error; });

    await expect(adapter.deleteQuotation({ quotationId: '8808' })).rejects.toBe(error);
    expect(transport.request).toHaveBeenCalledTimes(1);
  });

  it('propagates a 412 on the DELETE untouched and never retries with a wildcard', async () => {
    const conflict = httpError(412, {});
    const { transport, adapter } = build(async ({ method }) => {
      if (method === 'get') {
        return { etag: ETAG };
      }
      throw conflict;
    });

    await expect(adapter.deleteQuotation({ quotationId: '8808' })).rejects.toBe(conflict);

    const deletes = transport.request.mock.calls.filter(([options]) => options.method === 'delete');
    expect(deletes).toHaveLength(1);
    expect(deletes[0][0].headers['If-Match']).not.toBe('*');
  });

  it('does not DELETE when SAP gives no ETag', async () => {
    const { transport, adapter } = build(async () => ({ data: {}, etag: null }));

    await expect(adapter.deleteQuotation({ quotationId: '8808' })).rejects.toThrow('no ETag');
    expect(transport.request).toHaveBeenCalledTimes(1);
  });

  it('requires a quotation id', async () => {
    const { adapter } = build(async () => ({}));

    await expect(adapter.deleteQuotation({ quotationId: '  ' })).rejects.toThrow('quotation id is required');
  });
});

describe('isQuotationEntityNotFound', () => {
  it('needs both the 404 and an OData error code', () => {
    expect(isQuotationEntityNotFound(odataNotFound)).toBe(true);
    expect(isQuotationEntityNotFound(httpError(400, { error: { code: 'X' } }))).toBe(false);
    expect(isQuotationEntityNotFound(httpError(404, ''))).toBe(false);
    expect(isQuotationEntityNotFound(null)).toBe(false);
  });
});
