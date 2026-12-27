import { RELEASED_STATUS } from '#infrastructure/webhook/webhookEvent.service.js';

// Quotation events that must not run at the same time as a delete of the same deal.
const GUARDED_EVENT_TYPES = ['createQuotation', 'updateQuotation'];
const IN_FLIGHT_STATUSES = ['waiting', 'inprocess', 'sap_order_created'];

// createQuotation events whose SAP document exists (or existed) and still hold the dedup slot.
const RELEASABLE_STATUSES = ['completed', 'sap_created_hubspot_error'];

// WebhookEvent bookkeeping the deleteQuotation flow needs, kept apart from the queue/dedup
// service so the use case only sees two verbs: "is something else running for this deal?" and
// "release the creation of the document I just deleted".
export class MongooseDealQuotationEventRepository {
  // The event that must finish first, or null. Only events OLDER than the delete (smaller _id)
  // count: a newer one is processed after it by claim order, and a batch marks every event it
  // claimed `inprocess` up front, so counting newer ones would block a delete behind an event that
  // only sits in the same batch.
  async findInFlightQuotationEvent({ WebhookEvent, dealId, excludeEventId }) {
    if (!WebhookEvent || !dealId) {
      return null;
    }

    const query = {
      eventType: { $in: GUARDED_EVENT_TYPES },
      'payload.deal.hs_object_id': String(dealId),
      status: { $in: IN_FLIGHT_STATUSES },
    };

    if (excludeEventId) {
      query._id = { $lt: excludeEventId };
    }

    const found = WebhookEvent.findOne(query).select({ _id: 1, eventType: 1, status: 1 });

    return typeof found?.lean === 'function' ? found.lean() : found;
  }

  // Moves the completed createQuotation event(s) of the deal to `released`, frees their dedup slot
  // and records which document was deleted and when, so another quotation can be created for the
  // deal while the original creation stays on file. Idempotent: a second call matches nothing.
  async releaseCreations({
    WebhookEvent,
    dealId,
    documentNumber,
    deletedAt,
    deleteEventId,
  }) {
    if (!WebhookEvent || !dealId) {
      return { released: 0 };
    }

    const result = await WebhookEvent.updateMany(
      {
        eventType: 'createQuotation',
        'payload.deal.hs_object_id': String(dealId),
        status: { $in: RELEASABLE_STATUSES },
      },
      {
        $set: {
          status: RELEASED_STATUS,
          dedupActive: false,
          'payload.quotationDeleted': {
            documentNumber: documentNumber ?? null,
            deletedAt,
            deleteEventId: deleteEventId ? String(deleteEventId) : null,
          },
        },
      }
    );

    return { released: result?.modifiedCount ?? result?.nModified ?? 0 };
  }
}

export default MongooseDealQuotationEventRepository;
