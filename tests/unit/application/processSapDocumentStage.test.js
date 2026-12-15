import { jest } from '@jest/globals';
import {
  ProcessSapDocumentStage,
  DOCUMENT_STAGE_SKIP_REASONS,
} from '../../../src/application/use-cases/ProcessSapDocumentStage.js';

const PIPELINE = 'pipe-1';
const ORDER = { 1: 10, 2: 20, 3: 30, 4: 40, 5: 50 };

const CONFIG = {
  documents: {
    delivery: { isRequired: true, stages: { [PIPELINE]: '2' }, numberProperty: 'delivery_number' },
    invoice: { isRequired: true, stages: { [PIPELINE]: '3' }, numberProperty: 'invoice_number' },
    creditNote: { isRequired: true, stages: { [PIPELINE]: '5' }, numberProperty: 'credit_note_number' },
    purchaseRequest: { isRequired: false, stages: { [PIPELINE]: '1' }, numberProperty: 'pr_number' },
  },
};

function buildLogger() {
  return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function build({
  links = { 100: { dealId: 'deal-1' } },
  deals = { 'deal-1': { pipelineId: PIPELINE, stageId: '1' } },
  config = CONFIG,
  legacy = { isRequired: false, dealstage: null },
  fetchSapDocument = jest.fn(async () => null),
  updateDeal = jest.fn(async () => ({})),
} = {}) {
  const ports = {
    findOrderLink: jest.fn(async ({ sapDocEntry }) => links[sapDocEntry] ?? null),
    fetchSapDocument,
    getDocumentStageConfig: jest.fn(async () => config),
    getLegacyStageConfig: jest.fn(async () => legacy),
    getDealPipelineAndStage: jest.fn(async (dealId) => deals[dealId]),
    getPipelineStageOrder: jest.fn(async () => ORDER),
    updateDeal,
    logger: buildLogger(),
  };
  return { useCase: new ProcessSapDocumentStage(ports), ports };
}

const orderLines = (...entries) => entries.map((BaseEntry) => ({ BaseType: 17, BaseEntry }));

describe('ProcessSapDocumentStage', () => {
  it('exposes frozen stable skip reasons', () => {
    expect(Object.isFrozen(DOCUMENT_STAGE_SKIP_REASONS)).toBe(true);
    expect(DOCUMENT_STAGE_SKIP_REASONS).toMatchObject({
      CANCELLATION_DOCUMENT: 'cancellation_document',
      NO_ORDER_FOUND: 'no_order_found',
      ORDER_LINK_NOT_FOUND: 'order_link_not_found',
    });
  });

  it('skips cancellation documents without touching anything', async () => {
    const { useCase, ports } = build();
    const result = await useCase.execute({
      documentType: 'delivery',
      document: { DocNum: 1, CancelStatus: 'csCancellation', DocumentLines: orderLines(100) },
    });
    expect(result).toMatchObject({ status: 'skipped', reason: 'cancellation_document' });
    expect(ports.findOrderLink).not.toHaveBeenCalled();
    expect(ports.updateDeal).not.toHaveBeenCalled();
  });

  it('skips when no order is found', async () => {
    const { useCase, ports } = build();
    const result = await useCase.execute({
      documentType: 'delivery',
      document: { DocNum: 1, DocumentLines: [{ BaseType: -1, BaseEntry: null }] },
    });
    expect(result).toMatchObject({ status: 'skipped', reason: 'no_order_found' });
    expect(result.unresolved).toEqual([]);
    expect(ports.updateDeal).not.toHaveBeenCalled();
  });

  it('skips when the order has no link', async () => {
    const { useCase, ports } = build({ links: {} });
    const result = await useCase.execute({
      documentType: 'delivery',
      document: { DocNum: 1, DocumentLines: orderLines(100) },
    });
    expect(result).toMatchObject({ status: 'skipped', reason: 'order_link_not_found', dealIds: [] });
    expect(ports.updateDeal).not.toHaveBeenCalled();
  });

  it('moves the stage and writes the number for a delivery', async () => {
    const { useCase, ports } = build();
    const result = await useCase.execute({
      documentType: 'delivery',
      document: { DocEntry: 5, DocNum: 777, DocumentLines: orderLines(100) },
    });

    expect(ports.updateDeal).toHaveBeenCalledWith('deal-1', {
      properties: { dealstage: '2', delivery_number: '777' },
    });
    expect(ports.getPipelineStageOrder).toHaveBeenCalledWith(PIPELINE);
    expect(result).toMatchObject({
      status: 'updated',
      dealIds: ['deal-1'],
      movedDealIds: ['deal-1'],
      results: [{ dealId: 'deal-1', status: 'updated', reason: 'update_required', wrote: { stage: true, number: true } }],
    });
  });

  it('resolves an invoice through a delivery (two hops)', async () => {
    const fetchSapDocument = jest.fn(async ({ baseType, docEntry }) =>
      baseType === 15 && docEntry === 50 ? { DocumentLines: orderLines(100) } : null
    );
    const { useCase, ports } = build({ fetchSapDocument });
    const result = await useCase.execute({
      documentType: 'invoice',
      document: { DocNum: 900, DocumentLines: [{ BaseType: 15, BaseEntry: 50 }] },
    });

    expect(fetchSapDocument).toHaveBeenCalledWith({ baseType: 15, docEntry: 50 });
    expect(ports.updateDeal).toHaveBeenCalledWith('deal-1', {
      properties: { dealstage: '3', invoice_number: '900' },
    });
    expect(result.status).toBe('updated');
  });

  it('processes each deal of a consolidated document and reports unresolved bases', async () => {
    const fetchSapDocument = jest.fn(async () => null);
    const { useCase, ports } = build({
      links: { 100: { dealId: 'deal-1' }, 101: { dealId: 'deal-2' } },
      deals: {
        'deal-1': { pipelineId: PIPELINE, stageId: '1' },
        'deal-2': { pipelineId: PIPELINE, stageId: '2' },
      },
      fetchSapDocument,
    });
    const result = await useCase.execute({
      documentType: 'invoice',
      document: {
        DocNum: 901,
        DocumentLines: [...orderLines(100, 101), { BaseType: 15, BaseEntry: 77 }],
      },
    });

    expect(ports.updateDeal).toHaveBeenCalledTimes(2);
    expect(result.status).toBe('updated');
    expect(result.dealIds).toEqual(['deal-1', 'deal-2']);
    expect(result.unresolved).toEqual([expect.objectContaining({ reason: 'not_found', baseEntry: 77 })]);
  });

  it('deduplicates deals that share several orders', async () => {
    const { useCase, ports } = build({
      links: { 100: { dealId: 'deal-1' }, 101: { dealId: 'deal-1' } },
    });
    const result = await useCase.execute({
      documentType: 'delivery',
      document: { DocNum: 5, DocumentLines: orderLines(100, 101) },
    });
    expect(result.dealIds).toEqual(['deal-1']);
    expect(ports.updateDeal).toHaveBeenCalledTimes(1);
  });

  it('keeps the number when the stage would move backwards', async () => {
    const { useCase, ports } = build({
      deals: { 'deal-1': { pipelineId: PIPELINE, stageId: '4' } },
    });
    const result = await useCase.execute({
      documentType: 'delivery',
      document: { DocNum: 12, DocumentLines: orderLines(100) },
    });
    expect(ports.updateDeal).toHaveBeenCalledWith('deal-1', {
      properties: { delivery_number: '12' },
    });
    expect(result.status).toBe('updated');
    expect(result.results[0].wrote).toEqual({ stage: false, number: true });
  });

  it('skips a disabled document type', async () => {
    const { useCase, ports } = build();
    const result = await useCase.execute({
      documentType: 'purchaseRequest',
      document: { DocNum: 3, DocumentLines: orderLines(100) },
    });
    expect(result).toMatchObject({ status: 'skipped', reason: 'document_disabled' });
    expect(result.results[0]).toMatchObject({ dealId: 'deal-1', status: 'skipped', reason: 'document_disabled' });
    expect(ports.updateDeal).not.toHaveBeenCalled();
  });

  it('lets a credit note move the deal backwards', async () => {
    const { useCase, ports } = build({
      deals: { 'deal-1': { pipelineId: PIPELINE, stageId: '5' } },
      config: {
        documents: {
          creditNote: { isRequired: true, stages: { [PIPELINE]: '2' }, numberProperty: 'credit_note_number' },
        },
      },
    });
    await useCase.execute({
      documentType: 'creditNote',
      document: { DocNum: 44, DocumentLines: orderLines(100) },
    });
    expect(ports.updateDeal).toHaveBeenCalledWith('deal-1', {
      properties: { dealstage: '2', credit_note_number: '44' },
    });
  });

  describe('credit notes', () => {
    // Credit note (14) -> invoice (13) -> delivery (15) -> order (17).
    const CHAIN = {
      '13:30': { DocEntry: 30, DocumentLines: [{ BaseType: 15, BaseEntry: 20 }] },
      '15:20': { DocEntry: 20, DocumentLines: [{ BaseType: 17, BaseEntry: 100 }] },
    };
    const fetchChain = () =>
      jest.fn(async ({ baseType, docEntry }) => CHAIN[`${baseType}:${docEntry}`] ?? null);
    const creditNoteConfig = {
      documents: {
        creditNote: { isRequired: true, stages: { [PIPELINE]: '2' }, numberProperty: 'credit_note_number' },
      },
    };
    const creditNote = {
      DocNum: 77,
      CancelStatus: 'csNo',
      DocumentLines: [{ BaseType: 13, BaseEntry: 30 }],
    };

    it('walks credit note -> invoice -> delivery -> order and moves the deal', async () => {
      const { useCase, ports } = build({
        deals: { 'deal-1': { pipelineId: PIPELINE, stageId: '4' } },
        config: creditNoteConfig,
        fetchSapDocument: fetchChain(),
      });
      const result = await useCase.execute({ documentType: 'creditNote', document: creditNote });

      expect(result).toMatchObject({ status: 'updated', dealIds: ['deal-1'], unresolved: [] });
      expect(ports.findOrderLink).toHaveBeenCalledWith({ sapDocEntry: 100 });
      expect(ports.updateDeal).toHaveBeenCalledWith('deal-1', {
        properties: { dealstage: '2', credit_note_number: '77' },
      });
    });

    it('does not mistake a regular credit note (csNo) for a cancellation document', async () => {
      const { useCase } = build({ config: creditNoteConfig, fetchSapDocument: fetchChain() });
      const result = await useCase.execute({ documentType: 'creditNote', document: creditNote });

      expect(result.reason).not.toBe('cancellation_document');
      expect(result.status).toBe('updated');
    });

    it('still skips a credit note read with CancelStatus csCancellation', async () => {
      const { useCase, ports } = build({ config: creditNoteConfig, fetchSapDocument: fetchChain() });
      const result = await useCase.execute({
        documentType: 'creditNote',
        document: { ...creditNote, CancelStatus: 'csCancellation' },
      });

      expect(result).toMatchObject({ status: 'skipped', reason: 'cancellation_document' });
      expect(ports.updateDeal).not.toHaveBeenCalled();
    });

    it('only rewrites the same number when the deal is already in the target stage', async () => {
      const { useCase, ports } = build({
        deals: { 'deal-1': { pipelineId: PIPELINE, stageId: '2' } },
        config: creditNoteConfig,
        fetchSapDocument: fetchChain(),
      });
      const result = await useCase.execute({ documentType: 'creditNote', document: creditNote });

      expect(ports.updateDeal).toHaveBeenCalledWith('deal-1', {
        properties: { credit_note_number: '77' },
      });
      expect(result.results[0].wrote).toEqual({ stage: false, number: true });
    });

    it('skips a credit note without any base document', async () => {
      const { useCase, ports } = build({ config: creditNoteConfig, fetchSapDocument: fetchChain() });
      const result = await useCase.execute({
        documentType: 'creditNote',
        document: { DocNum: 5, CancelStatus: 'csNo', DocumentLines: [{ BaseType: -1, BaseEntry: null }] },
      });

      expect(result).toMatchObject({ status: 'skipped', reason: 'no_order_found' });
      expect(ports.updateDeal).not.toHaveBeenCalled();
    });
  });

  it('returns failed with the deals already moved when updateDeal throws on the second deal', async () => {
    const updateDeal = jest
      .fn()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('429 Too Many Requests'));
    const { useCase, ports } = build({
      links: { 100: { dealId: 'deal-1' }, 101: { dealId: 'deal-2' } },
      deals: {
        'deal-1': { pipelineId: PIPELINE, stageId: '1' },
        'deal-2': { pipelineId: PIPELINE, stageId: '1' },
      },
      updateDeal,
    });
    const result = await useCase.execute({
      documentType: 'delivery',
      document: { DocNum: 8, DocumentLines: orderLines(100, 101) },
    });

    expect(result).toMatchObject({
      status: 'failed',
      error: '429 Too Many Requests',
      movedDealIds: ['deal-1'],
      dealIds: ['deal-1', 'deal-2'],
    });
    expect(result.results).toEqual([expect.objectContaining({ dealId: 'deal-1', status: 'updated' })]);
    expect(ports.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ msg: expect.any(String), sapDocNum: 8, movedDealIds: ['deal-1'] })
    );
  });

  it('keeps the legacy invoice behavior when there are no documentStageSync documents', async () => {
    const { useCase, ports } = build({
      config: { documents: {} },
      legacy: { isRequired: true, dealstage: 'legacy-stage' },
    });
    const result = await useCase.execute({
      documentType: 'invoice',
      document: { DocNum: 1, DocumentLines: orderLines(100) },
    });
    expect(ports.updateDeal).toHaveBeenCalledWith('deal-1', {
      properties: { dealstage: 'legacy-stage' },
    });
    expect(ports.getPipelineStageOrder).not.toHaveBeenCalled();
    expect(result.status).toBe('updated');
  });

  it('does not move deliveries for a legacy-only tenant', async () => {
    const { useCase, ports } = build({
      config: { documents: {} },
      legacy: { isRequired: true, dealstage: 'legacy-stage' },
    });
    const result = await useCase.execute({
      documentType: 'delivery',
      document: { DocNum: 1, DocumentLines: orderLines(100) },
    });
    expect(result).toMatchObject({ status: 'skipped', reason: 'document_not_configured' });
    expect(ports.updateDeal).not.toHaveBeenCalled();
  });

  it('reads the configuration once per document', async () => {
    const { useCase, ports } = build({
      links: { 100: { dealId: 'deal-1' }, 101: { dealId: 'deal-2' } },
      deals: {
        'deal-1': { pipelineId: PIPELINE, stageId: '1' },
        'deal-2': { pipelineId: PIPELINE, stageId: '1' },
      },
    });
    await useCase.execute({
      documentType: 'delivery',
      document: { DocNum: 8, DocumentLines: orderLines(100, 101) },
    });
    expect(ports.getDocumentStageConfig).toHaveBeenCalledTimes(1);
    expect(ports.getLegacyStageConfig).toHaveBeenCalledTimes(1);
  });
});
