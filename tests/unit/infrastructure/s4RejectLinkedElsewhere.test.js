import { jest } from '@jest/globals';
import { S4DocumentBusinessPartnerResolver } from '../../../src/infrastructure/sap/customers/S4DocumentBusinessPartnerResolver.js';
import { S4SalesDocumentConfigRepository } from '../../../src/infrastructure/config/S4SalesDocumentConfigRepository.js';

const ON = { byTaxNumber: true, rejectLinkedElsewhere: true };

function setup({ duplicateCheck = ON, linked = null, owner = '700', person = false, ownId = '900', searchError = null } = {}) {
  const transport = {
    request: jest.fn(async ({ method, path }) => {
      if (method === 'post') {
        return { BusinessPartner: '500001' };
      }
      return owner && path.endsWith('A_BusinessPartnerTaxNumber') ? [{ BusinessPartner: owner }] : [];
    }),
  };
  const hubspotWebhookAdapter = {
    getAccessToken: jest.fn(async () => 'token'),
    findRecordBySapId: jest.fn(async () => {
      if (searchError) {
        throw searchError;
      }
      return linked;
    }),
    updateBusinessPartnerIds: jest.fn(async () => ({})),
  };
  const resolver = new S4DocumentBusinessPartnerResolver({
    transport,
    runtimeRepository: { resolveDefaultFindSAP: async () => 'BusinessPartner' },
    salesDocumentConfigRepository: new S4SalesDocumentConfigRepository(),
    hubspotWebhookAdapter,
    logger: { warn: jest.fn() },
  });
  const mappings = [
    ['BusinessPartner', 'idsap'],
    ['BusinessPartnerFullName', 'name'],
    ['to_BusinessPartnerTax.BPTaxType', 'tipo'],
    ['to_BusinessPartnerTax.BPTaxNumber', 'cedula'],
  ].map(([sourceField, targetField]) => ({ sourceField, targetField, isActive: true }));
  const record = { hs_object_id: ownId, name: 'Acme SRL', cedula: '131000001', tipo: 'DO1' };
  const run = () => resolver.findOrCreateForDocument({
    company: person ? null : record,
    contact: person ? record : null,
    companyExists: !person,
    contactExists: person,
    payload: person ? { contact: record } : { company: record },
    context: {
      mappings: { companyMappings: mappings, contactBusinessPartnerMappings: mappings },
      tenantModels: { Configuration: { findOne: async () => ({ value: { duplicateCheck } }) } },
      hubspotCredentials: {},
    },
    auditTrail: { payload_SAP: {}, response_SAP: {} },
    salesArea: { salesOrganization: 'TMDO', distributionChannel: '01', division: 'SC' },
  });
  const writes = () => transport.request.mock.calls.filter(([{ method }]) => method !== 'get').length;

  return { run, writes, hubspotWebhookAdapter };
}

describe('S/4 customer already linked to another HubSpot record', () => {
  it('rejects the quotation, names the record to use and writes nothing', async () => {
    const { run, writes, hubspotWebhookAdapter } = setup({ linked: { id: '901', name: 'Acme Original' } });

    await expect(run()).rejects.toMatchObject({
      name: 'PermanentWebhookError',
      message: expect.stringContaining('La empresa "Acme Original" ya existe en HubSpot'),
    });
    expect(writes()).toBe(0);
    expect(hubspotWebhookAdapter.updateBusinessPartnerIds).not.toHaveBeenCalled();
    expect(hubspotWebhookAdapter.findRecordBySapId)
      .toHaveBeenCalledWith({ token: 'token', sapId: '700', isContact: false });
  });

  it.each([
    ['nobody else has that customer', { linked: null }],
    ['it is the same company, sent from two deals', { linked: { id: '900', name: 'Acme SRL' } }],
    ['the company has no id to compare', { linked: { id: '901', name: 'Otra' }, ownId: '' }],
  ])('links the customer when %s', async (_name, options) => {
    const { run } = setup(options);

    expect((await run()).cardCode).toBe('700');
  });

  it('searches contacts when the customer is a person', async () => {
    const { run, hubspotWebhookAdapter } = setup({ person: true, linked: { id: '901', name: 'Ana Mora' } });

    await expect(run()).rejects.toThrow('El contacto "Ana Mora" ya existe en HubSpot');
    expect(hubspotWebhookAdapter.findRecordBySapId.mock.calls[0][0].isContact).toBe(true);
  });

  it('does not link when HubSpot cannot be searched: the event is retried', async () => {
    const { run, hubspotWebhookAdapter } = setup({ searchError: new Error('HubSpot 502') });

    await expect(run()).rejects.toThrow('HubSpot 502');
    expect(hubspotWebhookAdapter.updateBusinessPartnerIds).not.toHaveBeenCalled();
  });

  it('does not search HubSpot for a tax number that is new in SAP', async () => {
    const { run, hubspotWebhookAdapter } = setup({ owner: null });

    expect((await run()).cardCode).toBe('500001');
    expect(hubspotWebhookAdapter.findRecordBySapId).not.toHaveBeenCalled();
  });

  it.each([
    ['off', { byTaxNumber: true }],
    ['not exactly true', { byTaxNumber: true, rejectLinkedElsewhere: 'true' }],
  ])('links as before when the option is %s', async (_name, duplicateCheck) => {
    const { run, hubspotWebhookAdapter } = setup({ duplicateCheck, linked: { id: '901', name: 'Otra' } });

    expect((await run()).cardCode).toBe('700');
    expect(hubspotWebhookAdapter.findRecordBySapId).not.toHaveBeenCalled();
  });

  it('without byTaxNumber the option does nothing', async () => {
    const { run, hubspotWebhookAdapter } = setup({ duplicateCheck: { rejectLinkedElsewhere: true } });

    expect((await run()).cardCode).toBe('500001');
    expect(hubspotWebhookAdapter.findRecordBySapId).not.toHaveBeenCalled();
  });
});
