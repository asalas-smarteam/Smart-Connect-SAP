import { PermanentWebhookError } from '#shared/errors/index.js';
import { escapeODataString, toNonEmptyString } from '#shared/utils/string.utils.js';

const TAX_NUMBER_PATH = '/API_BUSINESS_PARTNER/A_BusinessPartnerTaxNumber';
const BUSINESS_PARTNER_PATH = '/API_BUSINESS_PARTNER/A_BusinessPartner';
const MAX_ROWS = 10;

function readRows(response) {
  if (Array.isArray(response)) {
    return response;
  }
  return Array.isArray(response?.value) ? response.value : [];
}

function uniquePartners(rows) {
  return [...new Set(rows.map((row) => toNonEmptyString(row?.BusinessPartner)).filter(Boolean))];
}

// Looks for a customer that is already in SAP before a new one is created. The tax number has its
// own entity, so it cannot be searched with a $filter on A_BusinessPartner. SAP errors propagate:
// the event is retried, which is safer than creating a possible duplicate.
export class S4BusinessPartnerDuplicateFinder {
  constructor({ transport } = {}) {
    if (!transport) {
      throw new Error('transport is required for S4BusinessPartnerDuplicateFinder');
    }
    this.transport = transport;
  }

  // Returns the BusinessPartner that owns the tax number, or null. Several owners cannot be
  // resolved automatically, so the seller has to choose.
  async findByTaxNumber({ number, type = null }) {
    const response = await this.transport.request({
      method: 'get',
      path: TAX_NUMBER_PATH,
      query: {
        $top: MAX_ROWS,
        $select: 'BusinessPartner,BPTaxType,BPTaxNumber',
        $filter: encodeURIComponent(`BPTaxNumber eq '${escapeODataString(number)}'`),
      },
    });
    // The same number under another tax type is another document (e.g. a foreign ID).
    const rows = readRows(response).filter((row) => {
      const rowType = toNonEmptyString(row?.BPTaxType);
      return !type || !rowType || rowType === type;
    });
    const partners = uniquePartners(rows);

    if (partners.length > 1) {
      throw new PermanentWebhookError(
        `Hay varios clientes en SAP con el número de identificación fiscal ${number}: ${partners.join(', ')}. Escribe en la empresa el número de SAP del correcto y vuelve a enviar la cotización.`
      );
    }

    return partners[0] ?? null;
  }

  async assertNameIsFree({ name1, name2 = null }) {
    const conditions = [`OrganizationBPName1 eq '${escapeODataString(name1)}'`];
    if (name2) {
      conditions.push(`OrganizationBPName2 eq '${escapeODataString(name2)}'`);
    }

    const response = await this.transport.request({
      method: 'get',
      path: BUSINESS_PARTNER_PATH,
      query: {
        $top: MAX_ROWS,
        $select: 'BusinessPartner,OrganizationBPName1,OrganizationBPName2',
        $filter: encodeURIComponent(conditions.join(' and ')),
      },
    });
    // A longer name that only shares the first 40 characters is a different customer.
    const partners = uniquePartners(readRows(response).filter(
      (row) => toNonEmptyString(row?.OrganizationBPName2) === toNonEmptyString(name2)
    ));

    if (partners.length > 0) {
      const name = [name1, name2].filter(Boolean).join(' ');
      throw new PermanentWebhookError(
        `Verificar: ya existe en SAP un cliente con el nombre "${name}" y otro número de identificación fiscal (${partners.join(', ')}). No se creó el cliente ni la cotización.`
      );
    }
  }
}

export default S4BusinessPartnerDuplicateFinder;
