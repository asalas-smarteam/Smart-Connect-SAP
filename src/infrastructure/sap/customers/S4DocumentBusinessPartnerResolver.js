import { mapHubspotToSapFields } from '#domain/orders/order-builder.service.js';
import { buildS4BusinessPartnerCreatePayload } from '#domain/business-partners/s4-business-partner-payload.service.js';
import { resolveBusinessPartnerSyncPlan } from '#application/use-cases/webhookQuotationSupport.js';
import {
  assertS4TaxIdentification,
  readS4TaxIdentification,
  resolveS4AccountingClerk,
} from '#domain/business-partners/s4-business-partner-rules.service.js';
import {
  assertNewCustomerCreditTerms,
  buildExistingCustomerCreditMessage,
  DEFAULT_CREDIT_ROLE,
  findSalesAreaPaymentTerms,
  isCreditTermsCheckApplicable,
  isCreditTermsViolation,
} from '#domain/business-partners/s4-credit-terms.service.js';
import { S4BusinessPartnerDuplicateFinder } from './S4BusinessPartnerDuplicateFinder.js';
import { S4BusinessPartnerExtender } from './S4BusinessPartnerExtender.js';
import { S4CustomerCompleter } from './S4CustomerCompleter.js';
import { PermanentWebhookError } from '#shared/errors/index.js';
import { escapeODataString, toNonEmptyString } from '#shared/utils/string.utils.js';

const BUSINESS_PARTNER_PATH = '/API_BUSINESS_PARTNER/A_BusinessPartner';
const BUSINESS_PARTNER_KEY_FIELD = 'BusinessPartner';
const BUSINESS_PARTNER_ROLE_PATH = '/API_BUSINESS_PARTNER/A_BusinessPartnerRole';

// S/4 no tiene ContactEmployees: un contacto es otro BusinessPartner con relación BUR001.
// Esta entrega no los crea (D6 del spec), así que el resultado es siempre este objeto vacío,
// con la MISMA forma que devuelve el camino de B1 para que el caso de uso no distinga.
const EMPTY_CONTACT_EMPLOYEE_RESULT = Object.freeze({
  created: false,
  internalCode: null,
  internalCodes: [],
  requestPayload: null,
  responsePayload: null,
  updateResults: [],
});

// El sourceField del FieldMapping usa punto ('to_Customer.BPTaxLongNumber'); un $filter de
// OData usa barra. Sin esta conversión el gateway devuelve 400 por sintaxis.
function toODataPath(field) {
  return String(field).split('.').join('/');
}

// Este gateway es OData **v2**: S4GatewayTransport devuelve `normalizeODataV2Response(...)`, y
// `unwrapODataV2Envelope` desenvuelve `{d:{results:[...]}}` entregando el ARRAY PELADO. Leer
// `response.value` (la forma de v4) no encontraba NUNCA: todo campo de búsqueda que no fuera la
// clave primaria -- incluido el 'EmailAddress' heredado por defecto -- caía a la creación, así
// que cada oferta (y cada reintento) daba de alta un cliente duplicado. Se acepta también la
// forma `.value` por si algún día el transporte deja de desenvolver, igual que
// S4GatewayTransport.fetchAll y S4CustomerAdapter contemplan las dos.
function readCollection(response) {
  if (Array.isArray(response)) {
    return response;
  }

  return Array.isArray(response?.value) ? response.value : [];
}

// Records where the customer stands on an error that is about to be rethrown unchanged, so the
// seller failure note can say whether the customer exists. Never replaces the error.
function annotateCustomer(error, state, cardCode) {
  if (error && typeof error === 'object' && !error.sellerNoteCustomer) {
    error.sellerNoteCustomer = { state, cardCode };
  }

  return error;
}

export class S4DocumentBusinessPartnerResolver {
  constructor({
    transport,
    runtimeRepository,
    salesDocumentConfigRepository,
    hubspotWebhookAdapter,
    webhookReferenceRepository,
    logger = { warn: () => {} },
    businessPartnerExtender = null,
    duplicateFinder = null,
    customerCompleter = null,
  }) {
    if (!transport) {
      throw new Error('transport is required for S4DocumentBusinessPartnerResolver');
    }
    this.transport = transport;
    this.runtimeRepository = runtimeRepository;
    this.salesDocumentConfigRepository = salesDocumentConfigRepository;
    this.hubspotWebhookAdapter = hubspotWebhookAdapter;
    this.webhookReferenceRepository = webhookReferenceRepository;
    this.logger = logger;
    // Optional collaborator; by default built from the same transport. It does nothing unless
    // the creation config enables `extendExisting`.
    this.businessPartnerExtender = businessPartnerExtender
      ?? new S4BusinessPartnerExtender({ transport, logger });
    // Both only act when the creation config enables their blocks.
    this.duplicateFinder = duplicateFinder ?? new S4BusinessPartnerDuplicateFinder({ transport });
    this.customerCompleter = customerCompleter ?? new S4CustomerCompleter({ transport, logger });
  }

  async findByKey(businessPartner) {
    try {
      return await this.transport.request({
        method: 'get',
        // Dos escapes distintos porque son dos problemas distintos: escapeODataString duplica
        // la comilla simple, que es lo que cierra el literal de clave de OData (sin eso un
        // valor con comilla busca OTRA clave, da 404 y termina en un alta duplicada), y
        // encodeURIComponent deja la URL válida (espacios, acentos). encodeURIComponent NO
        // toca la comilla simple, así que el literal duplicado sobrevive intacto. La búsqueda
        // por campo usa el mismo escapeODataString dentro del $filter.
        path: `${BUSINESS_PARTNER_PATH}('${encodeURIComponent(escapeODataString(businessPartner))}')`,
        query: { $select: 'BusinessPartner' },
      });
    } catch (error) {
      if (error?.response?.status === 404) {
        return null;
      }
      throw error;
    }
  }

  async findByField(field, value) {
    const response = await this.transport.request({
      method: 'get',
      path: BUSINESS_PARTNER_PATH,
      query: {
        $top: 1,
        $select: 'BusinessPartner',
        $filter: `${toODataPath(field)} eq '${escapeODataString(value)}'`,
      },
    });

    return readCollection(response)[0] ?? null;
  }

  async findOrCreateForDocument({
    payload,
    company,
    contact,
    companyExists,
    contactExists,
    context,
    auditTrail,
    salesArea,
  }) {
    const { mappings, tenantModels, hubspotCredentials } = context;

    // A deal with a contact but no company (B2C): the contact itself becomes the customer, a
    // category 1 (person) BusinessPartner mapped with the contact/businessPartner mappings.
    const contactHasRecord = Boolean(contactExists ?? contact);
    const contactIsBusinessPartner = !companyExists && contactHasRecord;

    if (!companyExists && !contactHasRecord) {
      throw new PermanentWebhookError(
        'A company or a contact is required to resolve the S/4 business partner: the deal has neither'
      );
    }

    const mappedSource = contactIsBusinessPartner
      ? mapHubspotToSapFields(contact || {}, mappings.contactBusinessPartnerMappings, {
        logger: this.logger,
      })
      : mapHubspotToSapFields(company || {}, mappings.companyMappings, {
        logger: this.logger,
      });

    const [defaultFindSAP, creationConfig] = await Promise.all([
      this.runtimeRepository.resolveDefaultFindSAP(tenantModels),
      this.salesDocumentConfigRepository.getBusinessPartnerCreationConfig({ tenantModels }),
    ]);

    const businessPartnerResult = await this.resolveBusinessPartner({
      mappedCompany: mappedSource,
      company: contactIsBusinessPartner ? null : company,
      defaultFindSAP,
      creationConfig,
      salesArea,
      category: contactIsBusinessPartner ? 'person' : 'organization',
      assertNotLinkedElsewhere: (sapId) => this.assertNotLinkedElsewhere({
        sapId,
        recordId: contactIsBusinessPartner ? payload?.contact?.hs_object_id : payload?.company?.hs_object_id,
        isContact: contactIsBusinessPartner,
        tenantModels,
        hubspotCredentials,
      }),
    });

    auditTrail.payload_SAP.businessPartner = businessPartnerResult.requestPayload;
    auditTrail.response_SAP.businessPartner = businessPartnerResult.responsePayload;

    const cardCode = businessPartnerResult.cardCode;
    const syncPlan = resolveBusinessPartnerSyncPlan({
      businessPartnerResult,
      company,
      contact,
      companyExists,
      // Sin ContactEmployees no hay nada que escribirle a un contacto que cuelga de una
      // empresa; solo cuando el contacto ES el cliente se sincroniza su idsap.
      contactExists: contactIsBusinessPartner,
    });

    let hubspotToken = null;

    if (syncPlan.shouldSyncBusinessPartnerIds) {
      try {
        hubspotToken = await this.hubspotWebhookAdapter.getAccessToken({
          tenantModels,
          hubspotCredentials,
        });
        auditTrail.response_hubspot = await this.hubspotWebhookAdapter.updateBusinessPartnerIds({
          token: hubspotToken,
          payload,
          cardCode,
          syncCompany: syncPlan.shouldSyncCompanySapId,
          syncContact: syncPlan.shouldSyncContactSapId,
        });
      } catch (error) {
        // The customer is already in SAP (created now or found): only the HubSpot write failed.
        throw annotateCustomer(error, businessPartnerResult.created === true ? 'created' : 'existing', cardCode);
      }
    }

    return {
      cardCode,
      businessPartnerResult,
      contactEmployeeResult: { ...EMPTY_CONTACT_EMPLOYEE_RESULT },
      contactEmployeeFailures: [],
      hubspotToken,
      dealContactIsContactEmployee: false,
      contactIsBusinessPartner,
    };
  }

  // A partner that already exists may lack the deal's company code or sales area. Extending it
  // here, before the quotation is built, is what keeps SAP from rejecting the document. SAP
  // errors propagate: a half-extended partner must stop the document, not be hidden.
  async buildFoundResult({ found, matchedBy, salesArea, creationConfig, category }) {
    const cardCode = toNonEmptyString(found.BusinessPartner);
    const creditTermsCheck = creationConfig?.creditTermsCheck?.existingCustomers?.enabled === true
      ? creationConfig.creditTermsCheck
      : null;
    const creditAudit = creditTermsCheck ? { status: 'skipped', reason: 'customer data not available' } : null;
    let extension;
    let clerk;

    try {
      extension = await this.businessPartnerExtender.ensureExtended({
        businessPartner: cardCode,
        salesArea,
        creationConfig,
        category,
        // Reuses the customer the extender reads anyway: option 2 adds at most one SAP call.
        ...(creditTermsCheck ? {
          beforeWrites: async ({ customer, salesAreaPlan }) => {
            Object.assign(creditAudit, await this.checkExistingCustomerCredit({
              cardCode, customer, salesAreaPlan, salesArea, creditTermsCheck,
            }));
          },
        } : {}),
      });
      const extendedCompany = extension?.extended?.company === true
        ? extension.requests.find((request) => request.CompanyCode)?.CompanyCode
        : null;
      clerk = await this.customerCompleter.sendAccountingClerk({
        businessPartner: cardCode,
        companyCode: extendedCompany,
        salesArea,
        accountingClerk: creationConfig?.accountingClerk,
      });
    } catch (error) {
      // The customer already existed: only its extension failed. Same error, one fact added.
      throw annotateCustomer(error, 'existing', cardCode);
    }

    if (creditAudit?.status === 'skipped') {
      this.logger?.warn?.({
        msg: 'S/4 credit terms check skipped for an existing customer: its sales area data was not read (needs extendExisting.enabled)',
        businessPartner: cardCode,
        reason: creditAudit.reason,
      });
    }

    return {
      cardCode,
      created: false,
      matchedBy,
      businessPartner: found,
      requestPayload: null,
      responsePayload: {
        matchedBy,
        businessPartner: found,
        ...(extension ? { extension } : {}),
        ...(creditAudit ? { creditTermsCheck: creditAudit } : {}),
        ...(clerk ? { completion: [clerk] } : {}),
      },
    };
  }

  // Option 2 of the credit terms check. The payment terms come from the customer data the extender
  // already read (no A_CustomerSalesArea GET). Only credit terms trigger the single extra call: the
  // role lookup. A failed lookup is NEVER read as "no role": the error is rethrown unchanged and
  // nothing is created (fail closed), so the usual machinery decides -- outages (timeout,
  // connection, 5xx) are retried by the batch and end in the normal failure note once retries run
  // out; any other error (403, 4xx) is permanent with the normal failure note. The "no credit"
  // message is only ever shown for an answered lookup that returned no row.
  async checkExistingCustomerCredit({ cardCode, customer, salesAreaPlan, salesArea, creditTermsCheck }) {
    if (!isCreditTermsCheckApplicable({ creditTermsCheck, logger: this.logger, scope: 'existingCustomers' })) {
      return { status: 'skipped', reason: 'cashTerms missing' };
    }

    // An existing row wins; a sales area the extender is about to create copies its terms from
    // the customer's own data, which the plan already holds.
    const rowTerms = findSalesAreaPaymentTerms(customer?.to_CustomerSalesArea, salesArea);
    const terms = rowTerms ?? toNonEmptyString(salesAreaPlan?.fields?.CustomerPaymentTerms) ?? '';

    if (rowTerms === null && !salesAreaPlan) {
      return { status: 'skipped', reason: 'no sales area data' };
    }

    const creditRole = creditTermsCheck.creditRole ?? DEFAULT_CREDIT_ROLE;
    const { cashTerms } = creditTermsCheck;

    // Cash terms and empty terms: decided without the lookup (roles are not needed).
    if (!isCreditTermsViolation({ terms, roles: [], cashTerms, creditRole })) {
      return { status: 'checked', terms: terms || null, roleLookup: false };
    }

    const response = await this.transport.request({
      method: 'get',
      path: BUSINESS_PARTNER_ROLE_PATH,
      query: {
        $filter: `BusinessPartner eq '${escapeODataString(cardCode)}' and BusinessPartnerRole eq '${escapeODataString(creditRole)}'`,
        $select: 'BusinessPartner,BusinessPartnerRole',
      },
    });
    const roles = readCollection(response).map((row) => row?.BusinessPartnerRole);

    if (isCreditTermsViolation({ terms, roles, cashTerms, creditRole })) {
      throw new PermanentWebhookError(buildExistingCustomerCreditMessage({ cardCode, terms, creditRole }));
    }

    return { status: 'checked', terms, roleLookup: true };
  }

  // The tax number of this record belongs to a SAP customer that another HubSpot record already
  // uses: it is a duplicate in HubSpot, so the seller is told which record to use. The same record
  // is not a duplicate of itself (two deals of a new customer sent at the same time).
  async assertNotLinkedElsewhere({ sapId, recordId, isContact, tenantModels, hubspotCredentials }) {
    const ownId = toNonEmptyString(recordId);

    if (!ownId) {
      this.logger?.warn?.({
        msg: 'S/4 business partner: HubSpot duplicate not checked, the record has no hs_object_id',
        sapId,
      });
      return;
    }

    const token = await this.hubspotWebhookAdapter.getAccessToken({ tenantModels, hubspotCredentials });
    const linked = await this.hubspotWebhookAdapter.findRecordBySapId({ token, sapId, isContact });

    if (linked && linked.id !== ownId) {
      const kind = isContact ? 'El contacto' : 'La empresa';
      const name = linked.name ? `"${linked.name}"` : linked.id;
      throw new PermanentWebhookError(
        `${kind} ${name} ya existe en HubSpot con el mismo número de identificación fiscal y es el cliente ${sapId} de SAP. No se creó el cliente ni la cotización: usa ese registro en el negocio.`
      );
    }
  }

  async resolveBusinessPartner({
    mappedCompany,
    company = null,
    defaultFindSAP,
    creationConfig,
    salesArea,
    category = 'organization',
    assertNotLinkedElsewhere = null,
  }) {
    const primaryField = toNonEmptyString(defaultFindSAP) || BUSINESS_PARTNER_KEY_FIELD;
    const primaryValue = toNonEmptyString(mappedCompany?.[primaryField]);

    if (primaryValue) {
      // La clave primaria se lee por key, que es una sola llamada y distingue 404 de "no hay
      // filas"; cualquier otro campo necesita $filter.
      const found = primaryField === BUSINESS_PARTNER_KEY_FIELD
        ? await this.findByKey(primaryValue)
        : await this.findByField(primaryField, primaryValue);

      if (found?.BusinessPartner) {
        return this.buildFoundResult({
          found, matchedBy: primaryField, salesArea, creationConfig, category,
        });
      }
    } else {
      // Sin valor no se emite NINGUNA búsqueda primaria y el flujo se va directo al fallback o
      // al alta. Con la configuración heredada (defaultFindSAP = 'EmailAddress', que en S/4 no
      // es un campo del BusinessPartner) ese es el caso por defecto, y sin este aviso la
      // creación de un cliente duplicado no deja ninguna huella de por qué no se buscó.
      this.logger?.warn?.({
        msg: 'BusinessPartner de S/4: sin búsqueda primaria porque el campo configurado llegó vacío',
        primaryField,
      });
    }

    const fallbackField = toNonEmptyString(creationConfig?.findFallbackField);
    const fallbackValue = fallbackField ? toNonEmptyString(mappedCompany?.[fallbackField]) : null;

    if (fallbackValue) {
      const found = await this.findByField(fallbackField, fallbackValue);

      if (found?.BusinessPartner) {
        return this.buildFoundResult({
          found, matchedBy: fallbackField, salesArea, creationConfig, category,
        });
      }
    }

    // From here on the customer is new. Everything that can be refused is refused before the POST.
    assertS4TaxIdentification({
      mappedCompany,
      validation: creationConfig?.taxIdValidation,
      category,
    });

    const duplicateCheck = creationConfig?.duplicateCheck;
    const tax = readS4TaxIdentification(mappedCompany);

    if (duplicateCheck?.byTaxNumber === true && tax.number) {
      const owner = await this.duplicateFinder.findByTaxNumber(tax);

      if (owner) {
        if (duplicateCheck.rejectLinkedElsewhere === true) {
          await assertNotLinkedElsewhere?.(owner);
        }

        return this.buildFoundResult({
          found: { BusinessPartner: owner }, matchedBy: 'BPTaxNumber', salesArea, creationConfig, category,
        });
      }
    }

    // Called for its check only: with onMissing 'reject' it stops before anything is created.
    resolveS4AccountingClerk({ salesArea, accountingClerk: creationConfig?.accountingClerk });

    const createPayload = buildS4BusinessPartnerCreatePayload({
      mappedCompany,
      company,
      creationConfig,
      salesArea,
      category,
      logger: this.logger,
    });

    // Option 1 of the credit terms check: reads the payload just built, so it adds no SAP call and
    // stops before any read or write of the creation (name check, POST).
    assertNewCustomerCreditTerms({
      createPayload,
      creditTermsCheck: creationConfig?.creditTermsCheck,
      logger: this.logger,
    });

    if (duplicateCheck?.byName === true && createPayload.OrganizationBPName1) {
      await this.duplicateFinder.assertNameIsFree({
        name1: createPayload.OrganizationBPName1,
        name2: createPayload.OrganizationBPName2,
      });
    }

    const created = await this.transport.request({
      method: 'post',
      path: BUSINESS_PARTNER_PATH,
      body: createPayload,
    });

    const cardCode = toNonEmptyString(created?.BusinessPartner);

    if (!cardCode) {
      throw new Error('La creación del BusinessPartner en S/4 no devolvió BusinessPartner');
    }

    let completion;

    try {
      completion = [
        await this.customerCompleter.completeGeneralData({
          businessPartner: cardCode,
          customer: createPayload.to_Customer,
          fields: creationConfig?.completeCustomerFields,
        }),
        await this.customerCompleter.sendAccountingClerk({
          businessPartner: cardCode,
          companyCode: createPayload.to_Customer?.to_CustomerCompany?.[0]?.CompanyCode,
          salesArea,
          accountingClerk: creationConfig?.accountingClerk,
        }),
      ].filter(Boolean);
    } catch (error) {
      // The customer exists in SAP from the POST on. Same error, one fact added.
      throw annotateCustomer(error, 'created', cardCode);
    }

    return {
      cardCode,
      created: true,
      matchedBy: null,
      businessPartner: created,
      requestPayload: createPayload,
      responsePayload: completion.length > 0 ? { ...created, completion } : created,
    };
  }
}

export default S4DocumentBusinessPartnerResolver;
