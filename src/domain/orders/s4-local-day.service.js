import { PermanentWebhookError } from '#shared/errors/index.js';
import { toNonEmptyString } from '#shared/utils/string.utils.js';

// Calendar day (YYYY-MM-DD) of `now` in the given IANA time zone. en-CA formats as YYYY-MM-DD,
// which also compares correctly as text. A missing or unknown time zone is a configuration
// mistake: it must end the event, not make Intl throw a RangeError that is retried. `subject`
// completes the message so each caller names the configuration block the zone came from.
export function localDayIn(timeZone, now, subject) {
  const zone = toNonEmptyString(timeZone);

  try {
    if (!zone) {
      throw new RangeError('empty time zone');
    }
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(now);
  } catch {
    throw new PermanentWebhookError(
      `La zona horaria "${zone ?? ''}" ${subject} no es válida. Corrígela en la configuración de la integración.`
    );
  }
}

export default { localDayIn };
