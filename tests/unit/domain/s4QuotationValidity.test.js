import { assertS4QuotationValidity } from '../../../src/domain/orders/s4-quotation-validity.service.js';
import { PermanentWebhookError } from '../../../src/shared/errors/index.js';

const validityCheck = { enabled: true, timeZone: 'America/Santo_Domingo' };
const now = new Date('2026-12-23T02:30:00.000Z'); // still December 22 in Santo Domingo
const check = (value, config = validityCheck) => () => assertS4QuotationValidity({
  mappedDealFields: { BindingPeriodValidityEndDate: value }, validityCheck: config, now,
});

describe('assertS4QuotationValidity', () => {
  it('accepts today and later, by the tenant calendar', () => {
    expect(check('2026-12-22T00:00:00')).not.toThrow();
    expect(check('2027-01-15')).not.toThrow();
  });

  it('rejects a past date and shows it as day/month/year', () => {
    expect(check('2026-12-21T00:00:00')).toThrow('venció el 21/12/2026');
  });

  it('rejects an empty or unreadable date', () => {
    expect(check(undefined)).toThrow('no tiene fecha de validez');
    expect(check('')).toThrow('no tiene fecha de validez');
    expect(check('mañana')).toThrow('no es una fecha válida');
    expect(check('2026-13-45')).toThrow('no es una fecha válida');
  });

  it.each([['Mars/Olympus'], [''], ['   '], [undefined]])(
    'ends in a permanent error when the configured time zone is %p',
    (timeZone) => {
      const run = check('2027-01-15', { enabled: true, timeZone });
      expect(run).toThrow(PermanentWebhookError);
      expect(run).toThrow('zona horaria');
      expect(run).toThrow('no es válida');
    }
  );

  it('does nothing when it is off', () => {
    expect(check('2020-01-01', null)).not.toThrow();
  });
});
