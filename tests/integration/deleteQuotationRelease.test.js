import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createWebhookEventModel } from '#infrastructure/database/models/tenant/WebhookEvent.js';
import { queueWebhookEvent } from '#infrastructure/webhook/webhookEvent.service.js';
import MongooseWebhookEventRepository from '#infrastructure/repositories/MongooseWebhookEventRepository.js';
import MongooseDealQuotationEventRepository from '#infrastructure/database/repositories/MongooseDealQuotationEventRepository.js';

// Real Mongo on purpose: the dedup slot is enforced by a partial UNIQUE index, so only the server
// can prove that a released creation really frees it for a new createQuotation.
let mongoServer;
let connection;
let WebhookEvent;
const repository = new MongooseDealQuotationEventRepository();
const payload = (dealId = 'deal-1') => ({ deal: { hs_object_id: dealId } });

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
  connection = await mongoose
    .createConnection(mongoServer.getUri(), { dbName: 'delete-quotation-test' })
    .asPromise();
  WebhookEvent = createWebhookEventModel(connection);
  await WebhookEvent.init();
}, 60000);

afterAll(async () => {
  await connection?.close();
  await mongoServer?.stop();
});

beforeEach(async () => {
  await WebhookEvent.deleteMany({});
});

async function completedCreation(dealId = 'deal-1') {
  const { eventId } = await queueWebhookEvent({ WebhookEvent, eventType: 'createQuotation', payload: payload(dealId) });
  await new MongooseWebhookEventRepository({ WebhookEvent }).markCompleted(
    { _id: eventId },
    { docEntry: 8808, docNum: 8808, cardCode: 'C1' }
  );
  return eventId;
}

describe('deleteQuotation releases the creation of the deal', () => {
  it('a completed createQuotation blocks a new one; after the release a new one is accepted', async () => {
    const creationId = await completedCreation();

    const blocked = await queueWebhookEvent({ WebhookEvent, eventType: 'createQuotation', payload: payload() });
    expect(blocked).toEqual({ duplicated: true, eventId: creationId });

    const { released } = await repository.releaseCreations({
      WebhookEvent,
      dealId: 'deal-1',
      documentNumber: 'TD8808',
      deletedAt: '2026-12-28T10:00:00.000Z',
      deleteEventId: 'delete-event-1',
    });
    expect(released).toBe(1);

    const again = await queueWebhookEvent({ WebhookEvent, eventType: 'createQuotation', payload: payload() });
    expect(again.duplicated).toBe(false);
    expect(String(again.eventId)).not.toBe(String(creationId));
  });

  it('keeps the original creation on file with the number and the date of the deletion', async () => {
    const creationId = await completedCreation();

    await repository.releaseCreations({
      WebhookEvent,
      dealId: 'deal-1',
      documentNumber: 'TD8808',
      deletedAt: '2026-12-28T10:00:00.000Z',
      deleteEventId: 'delete-event-1',
    });

    const stored = await WebhookEvent.findById(creationId).lean();
    expect(stored).toMatchObject({ status: 'released', dedupActive: false });
    expect(stored.payload.sapResult).toMatchObject({ docNum: 8808 });
    expect(stored.payload.quotationDeleted).toEqual({
      documentNumber: 'TD8808',
      deletedAt: '2026-12-28T10:00:00.000Z',
      deleteEventId: 'delete-event-1',
    });
  });

  it('is idempotent and touches only the creation of that deal', async () => {
    await completedCreation('deal-1');
    const other = await completedCreation('deal-2');
    const args = { WebhookEvent, dealId: 'deal-1', documentNumber: '1', deletedAt: 'x', deleteEventId: 'e' };

    expect((await repository.releaseCreations(args)).released).toBe(1);
    expect((await repository.releaseCreations(args)).released).toBe(0);
    expect((await WebhookEvent.findById(other).lean()).status).toBe('completed');
  });

  it('a released event that is later failed or reprocessed does not take the slot back by accident', async () => {
    await completedCreation();
    await repository.releaseCreations({ WebhookEvent, dealId: 'deal-1', documentNumber: '1', deletedAt: 'x', deleteEventId: 'e' });
    const fresh = await queueWebhookEvent({ WebhookEvent, eventType: 'createQuotation', payload: payload() });

    // markFailed on the released event keeps its slot free (status `released` is dedup-free).
    const stale = await WebhookEvent.findOne({ status: 'released' }).lean();
    await new MongooseWebhookEventRepository({ WebhookEvent }).markFailed(stale, {
      status: 'released',
      retries: 0,
      lastError: null,
    });

    expect((await WebhookEvent.findById(fresh.eventId).lean()).dedupActive).toBe(true);
    expect((await WebhookEvent.findById(stale._id).lean()).dedupActive).toBe(false);
  });
});

describe('findInFlightQuotationEvent', () => {
  it('finds an OLDER create/update still waiting or processing, and ignores newer, finished and other deals', async () => {
    const older = await WebhookEvent.create({ eventType: 'createQuotation', payload: payload(), status: 'inprocess', dedupActive: true });
    const deleteEvent = await WebhookEvent.create({ eventType: 'deleteQuotation', payload: payload(), status: 'inprocess' });
    await WebhookEvent.create({ eventType: 'updateQuotation', payload: payload(), status: 'waiting' }); // newer
    await WebhookEvent.create({ eventType: 'createQuotation', payload: payload('deal-9'), status: 'inprocess', dedupActive: true });

    const found = await repository.findInFlightQuotationEvent({
      WebhookEvent,
      dealId: 'deal-1',
      excludeEventId: deleteEvent._id,
    });
    expect(String(found._id)).toBe(String(older._id));

    await WebhookEvent.updateOne({ _id: older._id }, { $set: { status: 'completed' } });
    expect(await repository.findInFlightQuotationEvent({
      WebhookEvent,
      dealId: 'deal-1',
      excludeEventId: deleteEvent._id,
    })).toBeNull();
  });
});
