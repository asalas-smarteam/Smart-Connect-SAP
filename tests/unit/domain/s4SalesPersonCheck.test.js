import { assertS4SalesPerson } from '../../../src/domain/orders/s4-salesperson.service.js';
import { PermanentWebhookError } from '../../../src/shared/errors/index.js';

const on = { enabled: true };

describe('assertS4SalesPerson', () => {
  it.each([
    ['not configured', undefined],
    ['disabled', { enabled: false }],
    ['not a boolean true', { enabled: 'true' }],
  ])('does nothing when the option is %s', (_label, salesPersonCheck) => {
    expect(() => assertS4SalesPerson({ salesPersonCheck, hasOwner: false, salesPersonId: null })).not.toThrow();
  });

  it('rejects a deal without owner with a permanent error', () => {
    const run = () => assertS4SalesPerson({ salesPersonCheck: on, hasOwner: false, salesPersonId: null });

    expect(run).toThrow(PermanentWebhookError);
    expect(run).toThrow('El negocio no tiene propietario. Asigna un vendedor y vuelve a enviarlo.');
  });

  it('rejects an owner without SAP number', () => {
    expect(() => assertS4SalesPerson({ salesPersonCheck: on, hasOwner: true, salesPersonId: null }))
      .toThrow(new PermanentWebhookError(
        'El vendedor no tiene número de personal de SAP asignado. Pide que lo configuren y vuelve a enviar la cotización.'
      ));
  });

  it('includes the owner name when it is known', () => {
    expect(() => assertS4SalesPerson({ salesPersonCheck: on, hasOwner: true, ownerName: ' Ana Test ', salesPersonId: null }))
      .toThrow('El vendedor Ana Test no tiene número de personal de SAP asignado. Pide que lo configuren y vuelve a enviar la cotización.');
  });

  it('passes when the owner has a SAP number', () => {
    expect(() => assertS4SalesPerson({ salesPersonCheck: on, hasOwner: true, salesPersonId: '00000123' })).not.toThrow();
  });
});
