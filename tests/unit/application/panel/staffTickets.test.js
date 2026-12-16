import ClientTickets from '../../../../src/application/use-cases/panel/ClientTickets.js';
import StaffTickets from '../../../../src/application/use-cases/panel/StaffTickets.js';
import StaffInbox from '../../../../src/application/use-cases/panel/StaffInbox.js';
import {
  toClientDetail,
  toClientListItem,
  toStaffDetail,
  toStaffListItem,
} from '../../../../src/application/use-cases/panel/ticketView.js';
import { FakeTenantDirectory, RecordingAuditLog, TENANTS } from './panelFakes.js';
import {
  FakeAttachmentStore,
  FakeContextReader,
  InMemoryTicketRepository,
  SVG,
  image,
  steppingClock,
} from './ticketFakes.js';

const ACME = 'sap_integration_acme';
const ana = { id: 'u-ana', name: 'Ana Mora', role: 'admin', accountType: 'cliente', tenantKey: ACME };
const dev = { id: 'u-dev', name: 'Dev Smarteam', accountType: 'smarteam', tenantKey: null };

function build() {
  const ticketRepository = new InMemoryTicketRepository();
  const attachmentStore = new FakeAttachmentStore();
  const now = steppingClock();
  const client = new ClientTickets({
    ticketRepository,
    attachmentStore,
    contextReader: new FakeContextReader(),
    tenantDbPrefix: 'sap_integration',
    now,
  });
  const staff = new StaffTickets({
    ticketRepository,
    attachmentStore,
    tenantDirectory: new FakeTenantDirectory(TENANTS),
    now,
  });
  return { client, staff, ticketRepository, attachmentStore };
}

async function openTicket(ctx) {
  const result = await ctx.client.create({
    user: ana,
    fields: { title: 'No llegó', description: 'Detalle', category: 'documentos' },
  });
  return result.data;
}

function stored(ctx) {
  return ctx.ticketRepository.tickets(ACME)[0];
}

describe('StaffTickets — tenant validation', () => {
  it.each([
    ['an unknown tenant', 'sap_integration_fantasma'],
    ['a non-string tenant', { $ne: null }],
    ['an empty tenant', ''],
  ])('answers not_found for %s without touching any tenant database', async (_label, tenantKey) => {
    const ctx = build();
    const id = '0000000000000000000000ff';

    for (const call of [
      () => ctx.staff.get({ tenantKey, id }),
      () => ctx.staff.reply({ user: dev, tenantKey, id, fields: { body: 'x' } }),
      () => ctx.staff.setStatus({ user: dev, tenantKey, id, to: 'esperando_cliente' }),
      () => ctx.staff.resolve({ user: dev, tenantKey, id, fields: { message: 'a', internalResolution: 'b' } }),
      () => ctx.staff.setInternalResolution({ user: dev, tenantKey, id, text: 'x' }),
      () => ctx.staff.attachment({ tenantKey, id, fileId: id }),
    ]) {
      expect(await call()).toEqual({ ok: false, reason: 'NOT_FOUND' });
    }
    expect(ctx.ticketRepository.touchedTenants).toEqual([]);
  });

  it('answers not_found when the ticket is not in that tenant', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);

    expect(await ctx.staff.get({ tenantKey: 'sap_integration_initech', id: ticket.id })).toEqual({ ok: false, reason: 'NOT_FOUND' });
  });
});

describe('StaffTickets.get', () => {
  it('returns the staff detail with company and internal note and marks the staff view', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);
    stored(ctx).internalResolution = { text: 'Causa raíz', updatedAt: new Date('2026-10-12T11:00:00Z'), updatedBy: { userId: 'u-dev', name: 'Dev Smarteam' } };

    const result = await ctx.staff.get({ tenantKey: ACME, id: ticket.id });

    expect(result.data).toEqual(expect.objectContaining({
      tenantKey: ACME,
      companyName: 'Acme Industrial',
      hasNews: false,
      internalResolution: { text: 'Causa raíz', updatedAt: '2026-10-12T11:00:00.000Z', updatedBy: { name: 'Dev Smarteam' } },
    }));
    expect(stored(ctx).staffLastSeenAt).toBeInstanceOf(Date);
  });
});

describe('StaffTickets.reply', () => {
  it('first message on an open ticket moves it to en_progreso and sets firstResponseAt once', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);

    const first = await ctx.staff.reply({ user: dev, tenantKey: ACME, id: ticket.id, fields: { body: 'Lo revisamos' }, images: [image()] });
    const second = await ctx.staff.reply({ user: dev, tenantKey: ACME, id: ticket.id, fields: { body: 'Otra cosa' } });

    expect(first.statusCode).toBe(201);
    expect(first.data.status).toBe('en_progreso');
    expect(first.data.firstResponseAt).not.toBeNull();
    expect(second.data.firstResponseAt).toBe(first.data.firstResponseAt);
    expect(second.data.statusHistory.map(({ to }) => to)).toEqual(['abierto', 'en_progreso']);
    expect(second.data.messages.map(({ authorType }) => authorType)).toEqual(['smarteam', 'smarteam']);
  });

  it('keeps esperando_cliente when Smarteam writes again', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);
    stored(ctx).status = 'esperando_cliente';

    const result = await ctx.staff.reply({ user: dev, tenantKey: ACME, id: ticket.id, fields: { body: 'Recordatorio' } });

    expect(result.data.status).toBe('esperando_cliente');
  });

  it('answers invalid_transition on a resolved ticket', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);
    stored(ctx).status = 'resuelto';

    expect(await ctx.staff.reply({ user: dev, tenantKey: ACME, id: ticket.id, fields: { body: 'x' } })).toEqual({ ok: false, reason: 'INVALID_TRANSITION' });
  });

  it('marks news for the client and not for Smarteam', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);

    await ctx.staff.reply({ user: dev, tenantKey: ACME, id: ticket.id, fields: { body: 'Hola' } });
    const list = await ctx.client.list({ user: ana, query: {} });

    expect(list.data.items[0].hasNews).toBe(true);
  });
});

describe('StaffTickets.setStatus', () => {
  it.each([
    ['abierto', 'en_progreso', true],
    ['en_progreso', 'esperando_cliente', true],
    ['resuelto', 'en_progreso', true],
    ['abierto', 'esperando_cliente', false],
    ['abierto', 'resuelto', false],
    ['esperando_cliente', 'en_progreso', false],
    ['en_progreso', 'resuelto', false],
    ['en_progreso', 'cerrado', false],
  ])('%s → %s allowed: %s', async (from, to, allowed) => {
    const ctx = build();
    const ticket = await openTicket(ctx);
    stored(ctx).status = from;

    const result = await ctx.staff.setStatus({ user: dev, tenantKey: ACME, id: ticket.id, to });

    if (allowed) {
      expect(result.data.status).toBe(to);
      expect(result.data.statusHistory.at(-1)).toEqual(expect.objectContaining({ from, to, byType: 'smarteam', byName: 'Dev Smarteam' }));
    } else {
      expect(result).toEqual({ ok: false, reason: 'INVALID_TRANSITION' });
    }
  });

  it('taking an open ticket to en_progreso does not set firstResponseAt', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);

    const result = await ctx.staff.setStatus({ user: dev, tenantKey: ACME, id: ticket.id, to: 'en_progreso' });

    expect(result.data.status).toBe('en_progreso');
    expect(result.data.firstResponseAt).toBeNull();
    expect(stored(ctx).firstResponseAt ?? null).toBeNull();
  });
});

describe('StaffTickets.resolve', () => {
  it('requires the message to the client and the internal resolution', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);

    const noMessage = await ctx.staff.resolve({ user: dev, tenantKey: ACME, id: ticket.id, fields: { internalResolution: 'x' } });
    const noInternal = await ctx.staff.resolve({ user: dev, tenantKey: ACME, id: ticket.id, fields: { message: 'x' } });

    expect(noMessage.message).toBe('El mensaje al cliente es obligatorio.');
    expect(noInternal.message).toBe('La resolución interna es obligatorio.');
  });

  it.each(['abierto', 'en_progreso', 'esperando_cliente'])('resolves from %s', async (from) => {
    const ctx = build();
    const ticket = await openTicket(ctx);
    stored(ctx).status = from;

    const result = await ctx.staff.resolve({
      user: dev,
      tenantKey: ACME,
      id: ticket.id,
      fields: { message: 'Corregimos el mapeo', internalResolution: 'FieldMapping corregido' },
      images: [image()],
    });

    expect(result.data).toEqual(expect.objectContaining({ status: 'resuelto' }));
    expect(result.data.resolvedAt).not.toBeNull();
    expect(result.data.firstResponseAt).not.toBeNull();
    expect(result.data.internalResolution).toEqual(expect.objectContaining({ text: 'FieldMapping corregido', updatedBy: { name: 'Dev Smarteam' } }));
    expect(result.data.messages.at(-1)).toEqual(expect.objectContaining({ body: 'Corregimos el mapeo', authorType: 'smarteam' }));
  });

  it('answers invalid_transition for an already resolved ticket', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);
    stored(ctx).status = 'resuelto';

    expect(await ctx.staff.resolve({ user: dev, tenantKey: ACME, id: ticket.id, fields: { message: 'a', internalResolution: 'b' } }))
      .toEqual({ ok: false, reason: 'INVALID_TRANSITION' });
  });
});

describe('StaffTickets.setInternalResolution', () => {
  it('updates the note in any status and validates the text', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);

    const result = await ctx.staff.setInternalResolution({ user: dev, tenantKey: ACME, id: ticket.id, text: 'Nota' });
    const empty = await ctx.staff.setInternalResolution({ user: dev, tenantKey: ACME, id: ticket.id, text: '' });

    expect(result.data.internalResolution.text).toBe('Nota');
    expect(result.data.status).toBe('abierto');
    expect(empty.reason).toBe('VALIDATION_ERROR');
  });

  it('retries once when the status changed in the meantime', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);
    ctx.ticketRepository.conflictNextUpdate = true;

    const result = await ctx.staff.setInternalResolution({ user: dev, tenantKey: ACME, id: ticket.id, text: 'Nota' });

    expect(result.ok).toBe(true);
  });
});

describe('full support flow', () => {
  it('client opens, Smarteam asks, client answers, Smarteam resolves, client reopens', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);
    const tenantKey = ACME;
    const { id } = ticket;

    await ctx.staff.reply({ user: dev, tenantKey, id, fields: { body: '¿Qué lista de precios?' } });
    await ctx.staff.setStatus({ user: dev, tenantKey, id, to: 'esperando_cliente' });
    await ctx.client.reply({ user: ana, id, fields: { body: 'La base' } });
    await ctx.staff.resolve({ user: dev, tenantKey, id, fields: { message: 'Listo', internalResolution: 'Causa' } });
    const reopened = await ctx.client.reopen({ user: ana, id, message: 'Sigue fallando' });

    expect(reopened.data.statusHistory.map(({ from, to }) => `${from}->${to}`)).toEqual([
      'null->abierto',
      'abierto->en_progreso',
      'en_progreso->esperando_cliente',
      'esperando_cliente->en_progreso',
      'en_progreso->resuelto',
      'resuelto->abierto',
    ]);
    expect(reopened.data.reopenCount).toBe(1);
    expect(JSON.stringify(reopened.data)).not.toContain('Causa');
  });
});

describe('workLog in the ticket views (contrato 12, M6)', () => {
  const WORK_LOG = [
    {
      id: '6728f1aa1b2c3d4e5f607100',
      authorId: 'u-luis',
      authorName: 'Luis Vargas',
      hours: 1.75,
      internalNote: null,
      crmProjectId: null,
      messageId: '6728f1aa1b2c3d4e5f6070ff',
      resolved: false,
      statusAfter: 'en_progreso',
      via: 'session',
      tokenId: null,
      idempotencyKey: null,
      createdAt: new Date('2026-11-03T16:00:00.000Z'),
    },
    {
      id: '6729b0aa1b2c3d4e5f607182',
      authorId: 'u-ana',
      authorName: 'Ana Mora',
      hours: 2.5,
      internalNote: 'Nota interna secreta',
      crmProjectId: 'CRM-998877',
      messageId: '6729b0aa1b2c3d4e5f607181',
      resolved: false,
      statusAfter: 'en_progreso',
      via: 'token',
      tokenId: 'a00000000000000000000001',
      idempotencyKey: 'token:a00000000000000000000001:k',
      createdAt: new Date('2026-11-04T21:10:00.000Z'),
    },
  ];

  it('the staff detail always has workLog: empty without entries', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);

    const result = await ctx.staff.get({ tenantKey: ACME, id: ticket.id });

    expect(result.data.workLog).toEqual({ totalHours: 0, entries: [] });
  });

  it('the staff detail lists entries newest first with the total (2.5 + 1.75 = 4.25), also in mutation responses', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);
    stored(ctx).workLog = structuredClone(WORK_LOG);

    const detail = await ctx.staff.get({ tenantKey: ACME, id: ticket.id });
    const replied = await ctx.staff.reply({ user: dev, tenantKey: ACME, id: ticket.id, fields: { body: 'Hola' } });

    expect(detail.data.workLog).toEqual({
      totalHours: 4.25,
      entries: [
        {
          id: '6729b0aa1b2c3d4e5f607182',
          author: { name: 'Ana Mora' },
          hours: 2.5,
          internalNote: 'Nota interna secreta',
          crmProjectId: 'CRM-998877',
          createdAt: '2026-11-04T21:10:00.000Z',
          messageId: '6729b0aa1b2c3d4e5f607181',
        },
        {
          id: '6728f1aa1b2c3d4e5f607100',
          author: { name: 'Luis Vargas' },
          hours: 1.75,
          internalNote: null,
          crmProjectId: null,
          createdAt: '2026-11-03T16:00:00.000Z',
          messageId: '6728f1aa1b2c3d4e5f6070ff',
        },
      ],
    });
    expect(replied.data.workLog.totalHours).toBe(4.25);
    expect(JSON.stringify(detail.data.workLog)).not.toContain('idempotencyKey');
    expect(JSON.stringify(detail.data.workLog)).not.toContain('tokenId');
  });

  it('client detail and client list never contain workLog, hours, internalNote or crmProjectId', async () => {
    const ctx = build();
    const ticket = await openTicket(ctx);
    stored(ctx).workLog = structuredClone(WORK_LOG);

    const detail = await ctx.client.get({ user: ana, id: ticket.id });
    const list = await ctx.client.list({ user: ana, query: {} });

    for (const body of [detail.data, list.data]) {
      const serialized = JSON.stringify(body);
      ['"workLog"', '"hours"', '"internalNote"', '"crmProjectId"', 'Nota interna secreta', 'CRM-998877'].forEach((needle) => {
        expect(serialized).not.toContain(needle);
      });
    }
  });
});

// ---------- Contrato 15: tickets creados por Smarteam a nombre del cliente ----------

const INITECH = 'sap_integration_initech';
const EVENT_ID = '6711a0b1c2d3e4f501234567';
const staffDev = { id: 'u-dev', name: 'Dev Smarteam', email: 'dev@smarteam.test', accountType: 'smarteam', tenantKey: null };
const newFields = { title: 'No le llegan las cotizaciones', description: 'Lo pidió por WhatsApp', category: 'documentos' };

function buildCreate() {
  const ticketRepository = new InMemoryTicketRepository();
  const attachmentStore = new FakeAttachmentStore();
  const auditLog = new RecordingAuditLog();
  const contextReader = new FakeContextReader({
    events: { [ACME]: { [EVENT_ID]: { _id: EVENT_ID, eventType: 'createQuotation', status: 'errored', lastError: 'boom' } } },
  });
  const now = steppingClock();
  const tenantDirectory = new FakeTenantDirectory(TENANTS);
  const client = new ClientTickets({ ticketRepository, attachmentStore, contextReader, tenantDbPrefix: 'sap_integration', now });
  const staff = new StaffTickets({
    ticketRepository,
    attachmentStore,
    tenantDirectory,
    contextReader,
    tenantDbPrefix: 'sap_integration',
    auditLog,
    now,
  });
  const inbox = new StaffInbox({ ticketRepository, tenantDirectory });
  return { client, staff, inbox, ticketRepository, attachmentStore, auditLog };
}

describe('StaffTickets.create (contrato 15)', () => {
  it('creates the ticket in the tenant of the route with the tenant counter and code', async () => {
    const ctx = buildCreate();
    await ctx.client.create({ user: ana, fields: newFields });

    const result = await ctx.staff.create({
      user: staffDev,
      tenantKey: ACME,
      fields: { ...newFields, requestedBy: '  María López, por WhatsApp  ' },
      images: [image()],
    });

    expect(result.ok).toBe(true);
    expect(result.statusCode).toBe(201);
    const ticket = result.data;
    expect(ticket).toEqual(expect.objectContaining({
      code: 'ACME-0002',
      status: 'abierto',
      tenantKey: ACME,
      companyName: 'Acme Industrial',
      createdBy: { name: 'Dev Smarteam', role: null, accountType: 'smarteam' },
      requestedBy: 'María López, por WhatsApp',
      firstResponseAt: ticket.openedAt,
      hasNews: false,
      internalResolution: null,
      workLog: { entries: [], totalHours: 0 },
      messages: [],
    }));
    expect(ticket.statusHistory).toEqual([
      { from: null, to: 'abierto', byType: 'smarteam', byName: 'Dev Smarteam', at: ticket.openedAt },
    ]);
    expect(ticket.attachments).toHaveLength(1);
    expect(ctx.attachmentStore.files.get(ticket.attachments[0].fileId)).toEqual(expect.objectContaining({ tenantKey: ACME, ticketId: ticket.id }));

    const saved = ctx.ticketRepository.tickets(ACME)[1];
    expect(saved).toEqual(expect.objectContaining({
      createdBy: { userId: 'u-dev', name: 'Dev Smarteam', role: null, accountType: 'smarteam' },
      requestedBy: 'María López, por WhatsApp',
      lastPublicAuthorType: 'smarteam',
      clientLastSeenAt: null,
    }));
    expect(saved.firstResponseAt).toEqual(saved.openedAt);
    expect(saved.staffLastSeenAt).toEqual(saved.openedAt);
    expect(saved.lastActivityAt).toEqual(saved.openedAt);
  });

  it('shows news to the client and not to Smarteam', async () => {
    const ctx = buildCreate();
    const { data } = await ctx.staff.create({ user: staffDev, tenantKey: ACME, fields: newFields });

    const clientList = await ctx.client.list({ user: ana, query: {} });
    const inbox = await ctx.inbox.list({ query: {} });

    expect(clientList.data.items[0]).toEqual(expect.objectContaining({ id: data.id, hasNews: true }));
    expect(inbox.data.items[0]).toEqual(expect.objectContaining({ id: data.id, hasNews: false }));
  });

  it('accepts a suspended company and numbers it apart', async () => {
    const ctx = buildCreate();

    const result = await ctx.staff.create({ user: staffDev, tenantKey: INITECH, fields: newFields });

    expect(result.ok).toBe(true);
    expect(result.data.code).toBe('INITECH-0001');
    expect(ctx.ticketRepository.tickets(ACME)).toHaveLength(0);
  });

  it.each([
    ['an unknown tenant', 'sap_integration_fantasma'],
    ['a non-string tenant', { $ne: null }],
    ['an empty tenant', ''],
  ])('answers not_found for %s without touching any tenant database', async (_label, tenantKey) => {
    const ctx = buildCreate();

    expect(await ctx.staff.create({ user: staffDev, tenantKey, fields: newFields })).toEqual({ ok: false, reason: 'NOT_FOUND' });
    expect(ctx.ticketRepository.touchedTenants).toEqual([]);
    expect(ctx.auditLog.entries).toEqual([]);
  });

  it('links a context of the route tenant and answers not_found for another company', async () => {
    const ctx = buildCreate();

    const linked = await ctx.staff.create({
      user: staffDev,
      tenantKey: ACME,
      fields: { ...newFields, contextType: 'webhookEvent', contextId: EVENT_ID },
    });
    const crossed = await ctx.staff.create({
      user: staffDev,
      tenantKey: INITECH,
      fields: { ...newFields, contextType: 'webhookEvent', contextId: EVENT_ID },
    });

    expect(linked.data.context).toEqual(expect.objectContaining({ type: 'webhookEvent', refId: EVENT_ID }));
    expect(crossed).toEqual({ ok: false, reason: 'NOT_FOUND' });
    expect(ctx.ticketRepository.tickets(INITECH)).toHaveLength(0);
  });

  it.each([
    [undefined, null],
    ['', null],
    ['    ', null],
    ['  Juan, por correo ', 'Juan, por correo'],
    ['x'.repeat(120), 'x'.repeat(120)],
  ])('normalizes requestedBy %j to %j', async (requestedBy, expected) => {
    const ctx = buildCreate();

    const result = await ctx.staff.create({ user: staffDev, tenantKey: ACME, fields: { ...newFields, requestedBy } });

    expect(result.data.requestedBy).toBe(expected);
    expect(ctx.ticketRepository.tickets(ACME)[0].requestedBy).toBe(expected);
  });

  it.each([
    ['x'.repeat(121), 'El campo "Solicitado por" supera los 120 caracteres.'],
    [42, 'El campo "Solicitado por" debe ser texto.'],
    [{ $gt: '' }, 'El campo "Solicitado por" debe ser texto.'],
  ])('rejects requestedBy %j with validation_error', async (requestedBy, message) => {
    const ctx = buildCreate();

    const result = await ctx.staff.create({ user: staffDev, tenantKey: ACME, fields: { ...newFields, requestedBy } });

    expect(result).toEqual({ ok: false, reason: 'VALIDATION_ERROR', message });
    expect(ctx.ticketRepository.tickets(ACME)).toHaveLength(0);
  });

  it.each([
    [{ title: '' }, 'El título es obligatorio.'],
    [{ description: '   ' }, 'La descripción es obligatorio.'],
    [{ category: 'ventas' }, 'Elige una categoría.'],
    [{ contextType: 'logs', contextId: EVENT_ID }, 'Contexto inválido.'],
  ])('rejects %j with the same errors as the client', async (patch, message) => {
    const ctx = buildCreate();

    const result = await ctx.staff.create({ user: staffDev, tenantKey: ACME, fields: { ...newFields, ...patch } });

    expect(result).toEqual({ ok: false, reason: 'VALIDATION_ERROR', message });
  });

  it('rejects invalid images and stores nothing', async () => {
    const ctx = buildCreate();

    const result = await ctx.staff.create({ user: staffDev, tenantKey: ACME, fields: newFields, images: [image(SVG, 'x.png')] });

    expect(result.reason).toBe('INVALID_IMAGE');
    expect(ctx.attachmentStore.puts).toBe(0);
    expect(ctx.ticketRepository.tickets(ACME)).toHaveLength(0);
  });

  it('removes uploaded images when saving the ticket fails', async () => {
    const ctx = buildCreate();
    ctx.ticketRepository.failNextCreate = true;

    await expect(ctx.staff.create({ user: staffDev, tenantKey: ACME, fields: newFields, images: [image()] })).rejects.toThrow('insert failed');
    expect(ctx.attachmentStore.removed).toHaveLength(1);
    expect(ctx.auditLog.entries).toEqual([]);
  });

  it('audits ticket.created_by_staff without the title, the description or the requestedBy text', async () => {
    const ctx = buildCreate();

    const { data } = await ctx.staff.create({
      user: staffDev,
      tenantKey: ACME,
      fields: { ...newFields, requestedBy: 'María López, por WhatsApp' },
      ip: '203.0.113.7',
    });
    await ctx.staff.create({ user: staffDev, tenantKey: ACME, fields: newFields });

    expect(ctx.auditLog.actions()).toEqual(['ticket.created_by_staff', 'ticket.created_by_staff']);
    const [first, second] = ctx.auditLog.entries;
    expect(first).toEqual(expect.objectContaining({
      action: 'ticket.created_by_staff',
      source: 'panel',
      actor: { userId: 'u-dev', email: 'dev@smarteam.test', accountType: 'smarteam' },
      target: null,
      details: { tenantKey: ACME, ticketId: data.id, code: 'ACME-0001', hasRequestedBy: true },
      ip: '203.0.113.7',
      expiresAt: null,
    }));
    expect(second.details.hasRequestedBy).toBe(false);
    const serialized = JSON.stringify(ctx.auditLog.entries);
    for (const needle of ['No le llegan', 'WhatsApp', 'María']) {
      expect(serialized).not.toContain(needle);
    }
  });

  it('still creates the ticket when the audit log fails', async () => {
    const ctx = buildCreate();
    ctx.staff.auditLog = { record: async () => { throw new Error('audit down'); } };

    const result = await ctx.staff.create({ user: staffDev, tenantKey: ACME, fields: newFields });

    expect(result.ok).toBe(true);
  });

  it('behaves afterwards like any ticket: the client replies and Smarteam resolves', async () => {
    const ctx = buildCreate();
    const { data } = await ctx.staff.create({ user: staffDev, tenantKey: ACME, fields: newFields });

    const replied = await ctx.client.reply({ user: ana, id: data.id, fields: { body: 'Gracias' } });
    const resolved = await ctx.staff.resolve({ user: staffDev, tenantKey: ACME, id: data.id, fields: { message: 'Listo', internalResolution: 'Causa' } });

    expect(replied.ok).toBe(true);
    expect(resolved.data.status).toBe('resuelto');
    expect(resolved.data.firstResponseAt).toBe(data.openedAt);
  });
});

describe('ticket views — createdBy.accountType and requestedBy (contrato 15, P3)', () => {
  const tenant = { tenantKey: ACME, companyName: 'Acme Industrial' };
  // Ticket guardado antes del contrato 15: sin accountType ni requestedBy.
  const legacy = {
    id: '0000000000000000000000aa',
    code: 'ACME-0001',
    title: 't',
    description: 'd',
    category: 'documentos',
    status: 'abierto',
    context: null,
    createdBy: { userId: 'u-ana', name: 'Ana Mora', role: 'admin' },
    attachments: [],
    messages: [],
    statusHistory: [],
    openedAt: new Date('2026-10-01T00:00:00Z'),
    lastActivityAt: new Date('2026-10-01T00:00:00Z'),
    lastPublicAuthorType: 'cliente',
  };
  const bySmarteam = {
    ...legacy,
    createdBy: { userId: 'u-dev', name: 'Dev Smarteam', role: null, accountType: 'smarteam' },
    requestedBy: 'María López, por WhatsApp',
  };
  const views = [
    ['client list', (ticket) => toClientListItem(ticket)],
    ['client detail', (ticket) => toClientDetail(ticket)],
    ['staff list', (ticket) => toStaffListItem(ticket, tenant)],
    ['staff detail', (ticket) => toStaffDetail(ticket, tenant)],
  ];

  it.each(views)('%s: a ticket saved before contract 15 reads as cliente and null', (_label, view) => {
    const result = view(legacy);

    expect(result.createdBy).toEqual({ name: 'Ana Mora', role: 'admin', accountType: 'cliente' });
    expect(result.requestedBy).toBeNull();
  });

  it.each(views)('%s: a ticket opened by Smarteam carries accountType and requestedBy', (_label, view) => {
    const result = view(bySmarteam);

    expect(result.createdBy).toEqual({ name: 'Dev Smarteam', role: null, accountType: 'smarteam' });
    expect(result.requestedBy).toBe('María López, por WhatsApp');
  });

  it('the client list and detail of a ticket opened by Smarteam show requestedBy and never the user id', async () => {
    const ctx = buildCreate();
    const { data } = await ctx.staff.create({
      user: staffDev,
      tenantKey: ACME,
      fields: { ...newFields, requestedBy: 'María López, por WhatsApp' },
    });

    const list = await ctx.client.list({ user: ana, query: {} });
    const detail = await ctx.client.get({ user: ana, id: data.id });

    for (const view of [list.data.items[0], detail.data]) {
      expect(view.createdBy).toEqual({ name: 'Dev Smarteam', role: null, accountType: 'smarteam' });
      expect(view.requestedBy).toBe('María López, por WhatsApp');
      expect(view).not.toHaveProperty('internalResolution');
    }
    expect(JSON.stringify(list.data)).not.toContain('u-dev');
  });
});
