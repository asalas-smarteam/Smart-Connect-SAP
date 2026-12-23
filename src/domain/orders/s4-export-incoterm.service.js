import { PermanentWebhookError } from '#shared/errors/index.js';
import { toNonEmptyString } from '#shared/utils/string.utils.js';

// SAP field of the quotation header the deal mapping has to fill with the incoterm.
const INCOTERM_FIELD = 'IncotermsClassification';

// Opt-in (s4SalesDocument.incotermCheck). Some channels (export) need an incoterm on the quotation.
// With the option on, a quotation whose channel is listed and whose sales organization is not
// excepted is rejected when the incoterm is empty. It runs before the customer is created or
// extended and before any call to SAP for the quotation, so no business partner is left behind and
// no SAP number is issued. Off, or not configured, it does nothing.
export function assertS4ExportIncoterm({ mappedDealFields, incotermCheck, salesOrganization, distributionChannel }) {
  if (incotermCheck?.enabled !== true) {
    return;
  }

  const channel = toNonEmptyString(distributionChannel);
  const organization = toNonEmptyString(salesOrganization)?.toUpperCase() ?? null;
  const channels = Array.isArray(incotermCheck.distributionChannels) ? incotermCheck.distributionChannels : [];
  const excepted = Array.isArray(incotermCheck.exceptSalesOrganizations)
    ? incotermCheck.exceptSalesOrganizations
    : [];

  if (!channel || !channels.includes(channel)) {
    return;
  }

  if (organization && excepted.includes(organization)) {
    return;
  }

  if (!toNonEmptyString(mappedDealFields?.[INCOTERM_FIELD])) {
    throw new PermanentWebhookError(
      `La cotización del canal ${channel} no tiene incoterm. Completa el incoterm del negocio y vuelve a enviarla.`
    );
  }
}

export default { assertS4ExportIncoterm };
