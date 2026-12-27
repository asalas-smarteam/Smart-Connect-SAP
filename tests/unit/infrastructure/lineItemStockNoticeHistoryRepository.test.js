import { jest } from '@jest/globals';
import { LineItemStockNoticeHistoryRepository } from '../../../src/infrastructure/repositories/LineItemStockNoticeHistoryRepository.js';

// Chainable stand-in for the mongoose model: findOne(filter, projection).sort(order).lean().
function fakeModel(document) {
  const lean = jest.fn(async () => document);
  const sort = jest.fn(() => ({ lean }));
  const findOne = jest.fn(() => ({ sort }));

  return { model: { findOne }, findOne, sort };
}

const NOTICE = {
  kind: 'noStock', plant: 'P100', products: ['MAT2'], signature: 'noStock|P100|MAT2', noteWritten: true,
};

describe('LineItemStockNoticeHistoryRepository', () => {
  it('reads the notice of the most recent event of the deal that recorded one', async () => {
    const { model, findOne, sort } = fakeModel({
      audit: { rounds: [{ selectedWarehouseStock: { stockNotice: NOTICE } }] },
    });

    const result = await new LineItemStockNoticeHistoryRepository().readLast({
      tenantModels: { LineItemPriceWebhookEvent: model }, dealId: 77,
    });

    expect(result).toEqual(NOTICE);
    expect(findOne).toHaveBeenCalledWith(
      { dealId: '77', 'audit.rounds.selectedWarehouseStock.stockNotice.signature': { $exists: true } },
      { 'audit.rounds.selectedWarehouseStock.stockNotice': 1 }
    );
    expect(sort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  it('returns null when no earlier event recorded a notice', async () => {
    const { model } = fakeModel(null);

    await expect(new LineItemStockNoticeHistoryRepository().readLast({
      tenantModels: { LineItemPriceWebhookEvent: model }, dealId: '77',
    })).resolves.toBeNull();
  });

  it('returns null when the document has no notice in its rounds', async () => {
    const { model } = fakeModel({ audit: { rounds: [{ selectedWarehouseStock: {} }] } });

    await expect(new LineItemStockNoticeHistoryRepository().readLast({
      tenantModels: { LineItemPriceWebhookEvent: model }, dealId: '77',
    })).resolves.toBeNull();
  });

  it('returns null without asking the database when there is no model or no deal', async () => {
    const { model, findOne } = fakeModel(null);
    const repository = new LineItemStockNoticeHistoryRepository();

    await expect(repository.readLast({ tenantModels: {}, dealId: '77' })).resolves.toBeNull();
    await expect(repository.readLast({ tenantModels: { LineItemPriceWebhookEvent: model }, dealId: '' }))
      .resolves.toBeNull();
    await expect(repository.readLast()).resolves.toBeNull();
    expect(findOne).not.toHaveBeenCalled();
  });
});

describe('LineItemStockNoticeHistoryRepository.readLastPriceNote', () => {
  const NOTE = { kind: 'partial', signature: '["partial","C1"]', noteWritten: true };

  it('reads the price note record of the most recent event of the deal that recorded one', async () => {
    const { model, findOne, sort } = fakeModel({ audit: { rounds: [{ priceNote: NOTE }] } });

    const result = await new LineItemStockNoticeHistoryRepository().readLastPriceNote({
      tenantModels: { LineItemPriceWebhookEvent: model }, dealId: 77,
    });

    expect(result).toEqual(NOTE);
    expect(findOne).toHaveBeenCalledWith(
      { dealId: '77', 'audit.rounds.priceNote.signature': { $exists: true } },
      { 'audit.rounds.priceNote': 1 }
    );
    expect(sort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  it('returns the empty record too: it is what says "nothing to tell last time"', async () => {
    const empty = { kind: null, signature: '', noteWritten: false };
    const { model } = fakeModel({ audit: { rounds: [{ priceNote: empty }] } });

    await expect(new LineItemStockNoticeHistoryRepository().readLastPriceNote({
      tenantModels: { LineItemPriceWebhookEvent: model }, dealId: '77',
    })).resolves.toEqual(empty);
  });

  it('returns null with no earlier record, no model or no deal', async () => {
    const { model, findOne } = fakeModel(null);
    const repository = new LineItemStockNoticeHistoryRepository();

    await expect(repository.readLastPriceNote({
      tenantModels: { LineItemPriceWebhookEvent: model }, dealId: '77',
    })).resolves.toBeNull();
    expect(findOne).toHaveBeenCalledTimes(1);
    await expect(repository.readLastPriceNote({ tenantModels: {}, dealId: '77' })).resolves.toBeNull();
    await expect(repository.readLastPriceNote()).resolves.toBeNull();
    expect(findOne).toHaveBeenCalledTimes(1);
  });
});
