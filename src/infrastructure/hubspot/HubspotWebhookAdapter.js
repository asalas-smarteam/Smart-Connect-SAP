import hubspotAuthService from './hubspotAuthService.js';
import * as hubspotClient from './hubspotClient.js';
import { resolveHubspotPropertyNameBySapField } from '#domain/orders/order-builder.service.js';
import { toNonEmptyString } from '#shared/utils/string.utils.js';

// Ni undefined ni null: `String(null)` deja el texto "null" escrito en HubSpot, la misma
// basura contra la que ya se defienden los centinelas de cadena vacía de order-builder.service.
function isPresent(value) {
  return value !== undefined && value !== null;
}

export class HubspotWebhookAdapter {
  async getAccessToken({ tenantModels, hubspotCredentials }) {
    return hubspotAuthService.getAccessToken(
      hubspotCredentials.clientConfigId,
      hubspotCredentials,
      tenantModels
    );
  }

  async resolveAccessTokenForPortal({ tenantModels, portalId }) {
    const { HubspotCredentials } = tenantModels;
    const query = portalId ? { portalId } : {};
    let hubspotCredentials = await HubspotCredentials.findOne(query).lean();

    if (!hubspotCredentials) {
      hubspotCredentials = await HubspotCredentials.findOne({}).sort({ _id: 1 }).lean();
    }

    if (!hubspotCredentials?._id) {
      return null;
    }

    const token = await this.getAccessToken({ tenantModels, hubspotCredentials });
    return { token, hubspotCredentials };
  }

  // The HubSpot record already linked to that SAP customer, or null.
  async findRecordBySapId({ token, sapId, isContact = false }) {
    const record = isContact
      ? await hubspotClient.findContactByProperty(token, 'idsap', sapId, {
        properties: ['firstname', 'lastname', 'idsap'],
      })
      : await hubspotClient.findCompanyByProperty(token, 'idsap', sapId, {
        properties: ['name', 'idsap'],
      });
    const id = toNonEmptyString(record?.id);

    if (!id) {
      return null;
    }

    const { name, firstname, lastname } = record.properties ?? {};

    return {
      id,
      name: toNonEmptyString(name)
        ?? toNonEmptyString([firstname, lastname].filter(Boolean).join(' ')),
    };
  }

  async updateBusinessPartnerIds({
    token,
    payload,
    cardCode,
    syncCompany,
    syncContact,
  }) {
    const hubspotResponses = {
      deal: null,
      company: null,
      contact: null,
    };

    const companyObjectId = toNonEmptyString(payload?.company?.hs_object_id);
    const contactObjectId = toNonEmptyString(payload?.contact?.hs_object_id);

    if (syncCompany && companyObjectId) {
      hubspotResponses.company = await hubspotClient.updateCompany(token, companyObjectId, {
        properties: {
          idsap: cardCode,
        },
      });
    }

    if (syncContact && contactObjectId) {
      hubspotResponses.contact = await hubspotClient.updateContact(token, contactObjectId, {
        properties: {
          idsap: cardCode,
        },
      });
    }

    return hubspotResponses;
  }

  async updateAfterSap({
    tenantModels,
    hubspotCredentials,
    token,
    payload,
    dealMappings,
    orderResponse,
    cardCode,
    syncCompany,
    syncContact,
    contactEmployeeCode,
  }) {
    const resolvedToken = token || await this.getAccessToken({
      tenantModels,
      hubspotCredentials,
    });
    const hubspotResponses = {
      deal: null,
      company: null,
      contact: null,
    };

    const dealObjectId = toNonEmptyString(payload?.deal?.hs_object_id);
    const companyObjectId = toNonEmptyString(payload?.company?.hs_object_id);
    const contactObjectId = toNonEmptyString(payload?.contact?.hs_object_id);

    if (dealObjectId) {
      const docEntryProperty = resolveHubspotPropertyNameBySapField(dealMappings, 'DocEntry');
      const docNumProperty = resolveHubspotPropertyNameBySapField(dealMappings, 'DocNum');
      const dealProperties = {};

      // La guarda anterior era `!== undefined`, y `null !== undefined` es verdadero: un número
      // de documento nulo pasaba el filtro y `String(null)` escribía el TEXTO literal "null" en
      // la propiedad del negocio. El adapter de S/4 devuelve null cuando la respuesta no trae
      // número; B1 manda siempre un entero, así que para B1 esta guarda decide exactamente lo
      // mismo que antes (incluido el 0, que sigue viajando como "0").
      // S/4 numbers can be alphanumeric, in which case DocEntry/DocNum are null and the raw
      // text is in DocumentNumber; the numeric value still wins when present (B1, numeric S/4).
      const docEntryValue = isPresent(orderResponse?.DocEntry)
        ? orderResponse.DocEntry
        : orderResponse?.DocumentNumber;
      const docNumValue = isPresent(orderResponse?.DocNum)
        ? orderResponse.DocNum
        : orderResponse?.DocumentNumber;

      if (docEntryProperty && isPresent(docEntryValue)) {
        dealProperties[docEntryProperty] = String(docEntryValue);
      }

      if (docNumProperty && isPresent(docNumValue)) {
        dealProperties[docNumProperty] = String(docNumValue);
      }

      if (Object.keys(dealProperties).length > 0) {
        hubspotResponses.deal = await hubspotClient.updateDeal(resolvedToken, dealObjectId, {
          properties: dealProperties,
        });
      }
    }

    if (syncCompany && companyObjectId) {
      hubspotResponses.company = await hubspotClient.updateCompany(resolvedToken, companyObjectId, {
        properties: {
          idsap: cardCode,
        },
      });
    }

    if (syncContact && contactObjectId) {
      const contactProperties = {
        idsap: cardCode,
      };

      if (contactEmployeeCode) {
        contactProperties.internalcode = String(contactEmployeeCode);
      }

      hubspotResponses.contact = await hubspotClient.updateContact(resolvedToken, contactObjectId, {
        properties: contactProperties,
      });
    }

    return hubspotResponses;
  }

  // Undoes the document-number write-back of updateAfterSap once the SAP document was deleted:
  // the same two deal properties (the ones the deal mappings send DocEntry / DocNum to) are
  // written EMPTY, so the deal no longer shows a quotation that does not exist. A tenant that maps
  // neither property gets no call. Returns the HubSpot response, or null when nothing was sent.
  async clearQuotationReference({
    tenantModels,
    hubspotCredentials,
    token,
    payload,
    dealMappings,
  }) {
    const dealObjectId = toNonEmptyString(payload?.deal?.hs_object_id);
    const properties = [
      resolveHubspotPropertyNameBySapField(dealMappings, 'DocEntry'),
      resolveHubspotPropertyNameBySapField(dealMappings, 'DocNum'),
    ].filter(Boolean);

    if (!dealObjectId || properties.length === 0) {
      return null;
    }

    const resolvedToken = token || await this.getAccessToken({ tenantModels, hubspotCredentials });

    return hubspotClient.updateDeal(resolvedToken, dealObjectId, {
      properties: Object.fromEntries(properties.map((property) => [property, ''])),
    });
  }

  // Escribe el InternalCode de SAP en cada contacto de HubSpot que sí quedó
  // como ContactEmployee. Secuencial para no disparar el rate limit de
  // HubSpot con una empresa que tenga muchos contactos asociados.
  async updateContactEmployeeCodes({ token, internalCodes }) {
    const entries = Array.isArray(internalCodes) ? internalCodes : [];
    const responses = [];

    for (const entry of entries) {
      const contactObjectId = toNonEmptyString(entry?.contact?.hs_object_id);

      if (!contactObjectId || !entry?.internalCode) {
        continue;
      }

      responses.push(await hubspotClient.updateContact(token, contactObjectId, {
        // La propiedad de HubSpot es minúscula. No la confundas con la llave
        // internalCode del snapshot que se guarda en WebhookEvent.
        properties: { internalcode: String(entry.internalCode) },
      }));
    }

    return responses;
  }
}

export function mergeHubspotResponses(current, next) {
  return {
    deal: next?.deal ?? current?.deal ?? null,
    company: next?.company ?? current?.company ?? null,
    contact: next?.contact ?? current?.contact ?? null,
  };
}

export default HubspotWebhookAdapter;

