import { PermanentWebhookError } from '#shared/errors/index.js';
import { toNonEmptyString } from '#shared/utils/string.utils.js';
import { localDayIn } from './s4-local-day.service.js';

const VALIDITY_FIELD = 'BindingPeriodValidityEndDate';

function todayIn(timeZone, now) {
  return localDayIn(timeZone, now, 'de la configuración de validez de la cotización');
}

function toDisplayDate(isoDay) {
  return isoDay.split('-').reverse().join('/');
}

// Opt-in. A quotation that is valid until today is still accepted. Only the calendar day of the
// mapped value is read: SAP stores a pure date and the workflow sends it at midnight.
export function assertS4QuotationValidity({ mappedDealFields, validityCheck, now = new Date() }) {
  if (validityCheck?.enabled !== true) {
    return;
  }

  const value = toNonEmptyString(mappedDealFields?.[VALIDITY_FIELD]);

  if (!value) {
    throw new PermanentWebhookError(
      'La cotización no tiene fecha de validez. Completa la fecha de cierre del negocio y vuelve a enviarla.'
    );
  }

  const day = /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(value)?.[1] ?? null;

  if (!day || Number.isNaN(Date.parse(day))) {
    throw new PermanentWebhookError(
      `La fecha de validez "${value}" no es una fecha válida. Corrige la fecha de cierre del negocio y vuelve a enviar la cotización.`
    );
  }

  if (day < todayIn(validityCheck.timeZone, now)) {
    throw new PermanentWebhookError(
      `La fecha de validez de la cotización venció el ${toDisplayDate(day)}. Actualiza la fecha de cierre del negocio y vuelve a enviarla.`
    );
  }
}

export default { assertS4QuotationValidity };
