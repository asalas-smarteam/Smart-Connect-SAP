import { PermanentWebhookError } from '#shared/errors/index.js';
import { toNonEmptyString } from '#shared/utils/string.utils.js';

// Opt-in (s4SalesDocument.salesPersonCheck). With the option on, a quotation whose deal has no
// owner, or whose owner has no SAP personnel number, is rejected instead of going out without a
// salesperson. It runs before the customer is created or extended and before any call to SAP.
// Off, or not configured, it does nothing.
export function assertS4SalesPerson({ salesPersonCheck, hasOwner, ownerName, salesPersonId }) {
  if (salesPersonCheck?.enabled !== true) {
    return;
  }

  if (!hasOwner) {
    throw new PermanentWebhookError('El negocio no tiene propietario. Asigna un vendedor y vuelve a enviarlo.');
  }

  if (!toNonEmptyString(salesPersonId)) {
    const name = toNonEmptyString(ownerName);
    const seller = name ? `El vendedor ${name}` : 'El vendedor';

    throw new PermanentWebhookError(
      `${seller} no tiene número de personal de SAP asignado. Pide que lo configuren y vuelve a enviar la cotización.`
    );
  }
}

export default { assertS4SalesPerson };
