import { jest } from '@jest/globals';
import {
  isCancellationDocument,
  resolveOrderDocEntries,
  SAP_OBJECT_TYPES,
} from '../../../src/domain/document-lineage/document-lineage.service.js';

const line = (baseType, baseEntry) => ({ BaseType: baseType, BaseEntry: baseEntry });

// In-memory SAP: keys are `${baseType}:${docEntry}`.
function buildFetch(documents) {
  const calls = [];
  const fetchDocument = jest.fn(async ({ baseType, docEntry }) => {
    calls.push(`${baseType}:${docEntry}`);
    return documents[`${baseType}:${docEntry}`] ?? null;
  });
  return { fetchDocument, calls };
}

describe('SAP_OBJECT_TYPES', () => {
  it('exposes the SAP object type codes', () => {
    expect(SAP_OBJECT_TYPES).toMatchObject({
      invoice: 13,
      creditNote: 14,
      delivery: 15,
      order: 17,
      quotation: 23,
      purchaseRequest: 1470000113,
    });
  });
});

describe('resolveOrderDocEntries', () => {
  it('resolves a direct base 17 line without fetching anything', async () => {
    const { fetchDocument } = buildFetch({});
    const result = await resolveOrderDocEntries({
      documentLines: [line(17, 32027)],
      fetchDocument,
    });

    expect(result).toEqual({ orderDocEntries: [32027], hops: 0, unresolved: [] });
    expect(fetchDocument).not.toHaveBeenCalled();
  });

  it('resolves a purchase request that bases directly on an order', async () => {
    const { fetchDocument } = buildFetch({});
    const result = await resolveOrderDocEntries({
      documentLines: [line(17, 32027), line(17, 32027)],
      fetchDocument,
    });

    expect(result.orderDocEntries).toEqual([32027]);
  });

  it('resolves an invoice created directly from an order', async () => {
    const { fetchDocument } = buildFetch({});
    const result = await resolveOrderDocEntries({
      documentLines: [line(17, 500)],
      fetchDocument,
    });

    expect(result.orderDocEntries).toEqual([500]);
  });

  it('walks invoice -> delivery -> order in two hops', async () => {
    const { fetchDocument, calls } = buildFetch({
      '15:14678': { DocumentLines: [line(17, 32031)] },
    });
    const result = await resolveOrderDocEntries({
      documentLines: [line(15, 14678)],
      fetchDocument,
    });

    expect(result).toEqual({ orderDocEntries: [32031], hops: 1, unresolved: [] });
    expect(calls).toEqual(['15:14678']);
  });

  it('walks credit note -> invoice -> delivery -> order', async () => {
    const { fetchDocument } = buildFetch({
      '13:20389': { DocumentLines: [line(15, 14678)] },
      '15:14678': { DocumentLines: [line(17, 32031)] },
    });
    const result = await resolveOrderDocEntries({
      documentLines: [line(13, 20389)],
      fetchDocument,
    });

    expect(result).toEqual({ orderDocEntries: [32031], hops: 2, unresolved: [] });
  });

  it('returns several orders for a consolidated invoice from deliveries of different orders', async () => {
    const { fetchDocument } = buildFetch({
      '15:10': { DocumentLines: [line(17, 700)] },
      '15:11': { DocumentLines: [line(17, 701)] },
    });
    const result = await resolveOrderDocEntries({
      documentLines: [line(15, 10), line(15, 11)],
      fetchDocument,
    });

    expect(result.orderDocEntries.sort()).toEqual([700, 701]);
  });

  it('deduplicates orders and fetches each base document once', async () => {
    const { fetchDocument, calls } = buildFetch({
      '15:10': { DocumentLines: [line(17, 700), line(17, 700)] },
    });
    const result = await resolveOrderDocEntries({
      documentLines: [line(15, 10), line(15, 10), line(17, 700)],
      fetchDocument,
    });

    expect(result.orderDocEntries).toEqual([700]);
    expect(calls).toEqual(['15:10']);
  });

  it.each([
    [-1, -1],
    [null, 5],
    ['', 5],
    [undefined, 5],
    [17, null],
    [17, ''],
    [17, undefined],
    [17, 'abc'],
    [17, 1.5],
    [17, -3],
    [17, 0],
    [15, null],
  ])('skips a line with BaseType %p and BaseEntry %p', async (baseType, baseEntry) => {
    const { fetchDocument } = buildFetch({});
    const result = await resolveOrderDocEntries({
      documentLines: [line(baseType, baseEntry)],
      fetchDocument,
    });

    expect(result).toEqual({ orderDocEntries: [], hops: 0, unresolved: [] });
    expect(fetchDocument).not.toHaveBeenCalled();
  });

  it('accepts numeric strings for BaseType and BaseEntry', async () => {
    const { fetchDocument } = buildFetch({
      '15:10': { DocumentLines: [line('17', '700')] },
    });
    const result = await resolveOrderDocEntries({
      documentLines: [line('15', '10')],
      fetchDocument,
    });

    expect(result.orderDocEntries).toEqual([700]);
  });

  it('keeps other lines resolving while skipping invalid ones', async () => {
    const { fetchDocument } = buildFetch({});
    const result = await resolveOrderDocEntries({
      documentLines: [line(-1, -1), line(17, 900), line(null, null)],
      fetchDocument,
    });

    expect(result.orderDocEntries).toEqual([900]);
  });

  it('records an unresolved entry when the base document is not found', async () => {
    const { fetchDocument } = buildFetch({});
    const result = await resolveOrderDocEntries({
      documentLines: [line(15, 99), line(17, 800)],
      fetchDocument,
    });

    expect(result.orderDocEntries).toEqual([800]);
    expect(result.unresolved).toEqual([{ reason: 'not_found', baseType: 15, baseEntry: 99 }]);
  });

  it('records an unresolved entry when fetching throws and continues', async () => {
    const fetchDocument = jest.fn(async ({ docEntry }) => {
      if (docEntry === 1) {
        throw new Error('SAP down');
      }
      return { DocumentLines: [line(17, 600)] };
    });
    const result = await resolveOrderDocEntries({
      documentLines: [line(15, 1), line(15, 2)],
      fetchDocument,
    });

    expect(result.orderDocEntries).toEqual([600]);
    expect(result.unresolved).toEqual([
      { reason: 'fetch_failed', baseType: 15, baseEntry: 1, error: 'SAP down' },
    ]);
  });

  it('stops on a cycle between documents', async () => {
    const { fetchDocument, calls } = buildFetch({
      '13:1': { DocumentLines: [line(15, 2)] },
      '15:2': { DocumentLines: [line(13, 1)] },
    });
    const result = await resolveOrderDocEntries({
      documentLines: [line(13, 1)],
      fetchDocument,
    });

    expect(result.orderDocEntries).toEqual([]);
    expect(calls).toEqual(['13:1', '15:2']);
  });

  it('stops at maxHops and reports the unresolved base', async () => {
    const { fetchDocument } = buildFetch({
      '13:1': { DocumentLines: [line(15, 2)] },
      '15:2': { DocumentLines: [line(13, 3)] },
      '13:3': { DocumentLines: [line(17, 9)] },
    });
    const result = await resolveOrderDocEntries({
      documentLines: [line(13, 1)],
      fetchDocument,
      maxHops: 2,
    });

    expect(result.orderDocEntries).toEqual([]);
    expect(result.unresolved).toEqual([{ reason: 'max_hops', baseType: 13, baseEntry: 3 }]);
  });

  it('does not confuse the same DocEntry across object types', async () => {
    const { fetchDocument, calls } = buildFetch({
      '15:500': { DocumentLines: [line(17, 321)] },
    });
    const result = await resolveOrderDocEntries({
      documentLines: [line(17, 500), line(15, 500)],
      fetchDocument,
    });

    expect(result.orderDocEntries.sort()).toEqual([321, 500]);
    expect(calls).toEqual(['15:500']);
  });

  it('walks a cancellation document through delivery and invoice bases like any other', async () => {
    const { fetchDocument } = buildFetch({
      '15:20': { CancelStatus: 'csYes', DocumentLines: [line(17, 40)] },
      '13:30': { CancelStatus: 'csYes', DocumentLines: [line(15, 20)] },
    });

    const deliveryCancellation = await resolveOrderDocEntries({
      documentLines: [line(15, 20)],
      fetchDocument,
    });
    const invoiceCancellation = await resolveOrderDocEntries({
      documentLines: [line(13, 30)],
      fetchDocument,
    });

    expect(deliveryCancellation.orderDocEntries).toEqual([40]);
    expect(invoiceCancellation.orderDocEntries).toEqual([40]);
  });

  it('ignores a fetched document without lines', async () => {
    const { fetchDocument } = buildFetch({ '15:1': { DocumentLines: [] } });
    const result = await resolveOrderDocEntries({
      documentLines: [line(15, 1)],
      fetchDocument,
    });

    expect(result).toEqual({ orderDocEntries: [], hops: 1, unresolved: [] });
  });

  it.each([[undefined], [null], [[]], ['nope']])('handles documentLines %p', async (documentLines) => {
    const { fetchDocument } = buildFetch({});
    const result = await resolveOrderDocEntries({ documentLines, fetchDocument });

    expect(result).toEqual({ orderDocEntries: [], hops: 0, unresolved: [] });
  });
});

describe('isCancellationDocument', () => {
  it('detects a cancellation document', () => {
    expect(isCancellationDocument({ CancelStatus: 'csCancellation' })).toBe(true);
  });

  it.each([[{ CancelStatus: 'csNo' }], [{ CancelStatus: 'csYes' }], [{}], [null], [undefined]])(
    'is false for %p',
    (document) => {
      expect(isCancellationDocument(document)).toBe(false);
    },
  );
});
