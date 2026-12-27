// Reads the stock notice that the previous price event of a deal recorded in its audit, so the
// same notice is not written again when nothing changed. It reuses the existing per-event
// collection (`LineItemPriceWebhookEvents`, index {dealId, createdAt}); nothing new is stored: the
// use case records `stockNotice` inside the audit block it already writes.
//
// Shape read back (`audit.rounds[0].selectedWarehouseStock.stockNotice`):
//   { kind: 'noStock' | 'unavailable' | null, plant, products: ['MAT1'], signature: '...', noteWritten: true }
// A record with `kind: null` and an empty signature means "last time there was nothing to tell",
// which is what lets a notice that went away and came back be written again.
//
// Fail-open by contract (the caller catches): a read error means the notice is written, because a
// repeated note is better than a lost one.
const STOCK_NOTICE_PATH = 'audit.rounds.selectedWarehouseStock.stockNotice';
const PRICE_NOTE_PATH = 'audit.rounds.priceNote';

export class LineItemStockNoticeHistoryRepository {
  async readLast({ tenantModels, dealId } = {}) {
    const Event = tenantModels?.LineItemPriceWebhookEvent;
    const id = dealId === null || typeof dealId === 'undefined' ? '' : String(dealId).trim();

    if (!Event || !id) {
      return null;
    }

    const document = await Event.findOne(
      { dealId: id, [`${STOCK_NOTICE_PATH}.signature`]: { $exists: true } },
      { [STOCK_NOTICE_PATH]: 1 }
    ).sort({ createdAt: -1 }).lean();

    const rounds = Array.isArray(document?.audit?.rounds) ? document.audit.rounds : [];

    return rounds.map((round) => round?.selectedWarehouseStock?.stockNotice).find(Boolean) ?? null;
  }

  // Same idea for the price note (`s4PriceList.sellerNotes`): the record the previous event of the
  // deal left in `audit.rounds[0].priceNote` = `{ kind, signature, noteWritten }`. An empty
  // signature means that event had nothing to tell. Fail-open by contract, like `readLast`.
  async readLastPriceNote({ tenantModels, dealId } = {}) {
    const Event = tenantModels?.LineItemPriceWebhookEvent;
    const id = dealId === null || typeof dealId === 'undefined' ? '' : String(dealId).trim();

    if (!Event || !id) {
      return null;
    }

    const document = await Event.findOne(
      { dealId: id, [`${PRICE_NOTE_PATH}.signature`]: { $exists: true } },
      { [PRICE_NOTE_PATH]: 1 }
    ).sort({ createdAt: -1 }).lean();

    const rounds = Array.isArray(document?.audit?.rounds) ? document.audit.rounds : [];

    return rounds.map((round) => round?.priceNote).find(Boolean) ?? null;
  }
}

export default LineItemStockNoticeHistoryRepository;
