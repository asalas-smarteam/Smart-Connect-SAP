import { jest } from '@jest/globals';
import {
  getDocumentStageSyncConfig,
  DOCUMENT_STAGE_SYNC_CONFIG_KEY,
  DOCUMENT_TYPES,
} from '../../../src/infrastructure/config/documentStageSync.config.js';

const modelsWith = (value, { lean = true } = {}) => {
  const doc = value === undefined ? null : { value };
  const findOne = jest.fn(() => (lean ? { lean: async () => doc } : Promise.resolve(doc)));
  return { models: { Configuration: { findOne } }, findOne };
};

describe('getDocumentStageSyncConfig', () => {
  it('exposes the key and document types', () => {
    expect(DOCUMENT_STAGE_SYNC_CONFIG_KEY).toBe('documentStageSync');
    expect(DOCUMENT_TYPES).toEqual(['purchaseRequest', 'delivery', 'invoice', 'creditNote']);
  });

  it('reads and normalizes the stored value', async () => {
    const { models, findOne } = modelsWith({
      documents: {
        invoice: { isRequired: 'true', stages: { 111: 222, p2: ' s3 ', bad: '', nul: null } },
        delivery: { isRequired: false, stages: { p1: 's1' } },
        unknownDoc: { isRequired: true, stages: { p1: 's1' } },
      },
    });

    const result = await getDocumentStageSyncConfig({ tenantModels: models });

    expect(findOne).toHaveBeenCalledWith({ key: 'documentStageSync' });
    expect(result).toEqual({
      documents: {
        invoice: { isRequired: true, stages: { 111: '222', p2: 's3' }, numberProperty: null },
        delivery: { isRequired: false, stages: { p1: 's1' }, numberProperty: null },
      },
    });
  });

  it.each([
    ['padded', '  fact_num ', 'fact_num'],
    ['plain', 'fact_num', 'fact_num'],
    ['blank', '   ', null],
    ['empty', '', null],
    ['number', 5, null],
    ['object', {}, null],
    ['null', null, null],
    ['missing', undefined, null],
  ])('normalizes numberProperty (%s)', async (_label, raw, expected) => {
    const { models } = modelsWith({
      documents: { invoice: { isRequired: true, stages: {}, numberProperty: raw } },
    });
    const result = await getDocumentStageSyncConfig({ tenantModels: models });
    expect(result.documents.invoice.numberProperty).toBe(expected);
  });

  it('reads from tenantContext.tenantModels and works without lean', async () => {
    const { models } = modelsWith({ documents: { creditNote: { isRequired: true, stages: { p: 's' } } } }, { lean: false });
    const result = await getDocumentStageSyncConfig({ tenantContext: { tenantModels: models } });
    expect(result.documents.creditNote).toEqual({ isRequired: true, stages: { p: 's' }, numberProperty: null });
  });

  it.each([undefined, null, 'x', 5, [], { documents: [] }, { documents: 'x' }, {}])(
    'returns no documents for value %j',
    async (value) => {
      const { models } = modelsWith(value);
      expect(await getDocumentStageSyncConfig({ tenantModels: models })).toEqual({ documents: {} });
    }
  );

  it('defaults a malformed document entry to disabled without stages', async () => {
    const { models } = modelsWith({ documents: { invoice: 'x', delivery: { stages: [] }, creditNote: { isRequired: 'yes' } } });
    const result = await getDocumentStageSyncConfig({ tenantModels: models });
    expect(result.documents.invoice).toEqual({ isRequired: false, stages: {}, numberProperty: null });
    expect(result.documents.delivery).toEqual({ isRequired: false, stages: {}, numberProperty: null });
    expect(result.documents.creditNote).toEqual({ isRequired: false, stages: {}, numberProperty: null });
  });

  it('returns no documents without a Configuration model', async () => {
    expect(await getDocumentStageSyncConfig({})).toEqual({ documents: {} });
    expect(await getDocumentStageSyncConfig()).toEqual({ documents: {} });
  });
});
