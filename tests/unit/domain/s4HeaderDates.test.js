import {
  S4_HEADER_DATE_FIELDS,
  buildS4QuotationPayload,
} from '../../../src/domain/orders/s4-sales-document-builder.service.js';
import { S4SalesDocumentConfigRepository } from '../../../src/infrastructure/config/S4SalesDocumentConfigRepository.js';
import { PermanentWebhookError } from '../../../src/shared/errors/index.js';

const CONFIG = {
  quotationType: 'ZQ01',
  salesOrganization: 'ORG1',
  distributionChannel: '02',
  division: '00',
  salesPersonPartnerFunction: 'VE',
  priceConditionType: null,
};

// 2026-12-24 02:30 UTC is still the evening of 2026-12-23 in a UTC-4 / UTC-6 zone.
const EVENING_UTC = new Date('2026-12-24T02:30:00Z');

function buildArgs(overrides = {}) {
  return {
    soldToParty: '100053',
    lineItems: [{ hs_sku: '1001', quantity: 1 }],
    productMappings: [{ sourceField: 'ItemCode', targetField: 'hs_sku', isActive: true }],
    lineMappings: [],
    mappedDealFields: {
      RequestedDeliveryDate: '2027-01-31T00:00:00',
      BindingPeriodValidityEndDate: '2027-01-31T00:00:00',
    },
    salesDocumentConfig: CONFIG,
    warehouseFields: [],
    salesPersonId: null,
    logger: null,
    now: EVENING_UTC,
    ...overrides,
  };
}

describe('s4SalesDocument.headerDates in the quotation payload', () => {
  const baseline = buildS4QuotationPayload(buildArgs());

  it.each([
    ['absent', undefined],
    ['disabled', { enabled: false, timeZone: 'America/Costa_Rica' }],
    ['not a boolean true', { enabled: 'true', timeZone: 'America/Costa_Rica' }],
  ])('leaves the payload identical to the one without the option when it is %s', (_label, headerDates) => {
    const payload = buildS4QuotationPayload(buildArgs({
      salesDocumentConfig: { ...CONFIG, headerDates },
    }));

    expect(payload).toEqual(baseline);
    for (const field of S4_HEADER_DATE_FIELDS) {
      expect(payload).not.toHaveProperty(field);
    }
  });

  it('adds the four dates with the customer local day when enabled', () => {
    const payload = buildS4QuotationPayload(buildArgs({
      salesDocumentConfig: { ...CONFIG, headerDates: { enabled: true, timeZone: 'America/Costa_Rica' } },
    }));

    expect(payload).toEqual({
      ...baseline,
      SalesQuotationDate: '2026-12-23T00:00:00',
      PricingDate: '2026-12-23T00:00:00',
      BindingPeriodValidityStartDate: '2026-12-23T00:00:00',
      CustomerPurchaseOrderDate: '2026-12-23T00:00:00',
    });
  });

  it('uses the local day, not the UTC day, in the evening', () => {
    const utcDay = EVENING_UTC.toISOString().slice(0, 10);
    const payload = buildS4QuotationPayload(buildArgs({
      salesDocumentConfig: { ...CONFIG, headerDates: { enabled: true, timeZone: 'America/Santo_Domingo' } },
    }));

    expect(utcDay).toBe('2026-12-24');
    expect(payload.PricingDate).toBe('2026-12-23T00:00:00');
  });

  it('uses the next day once the local midnight has passed', () => {
    const payload = buildS4QuotationPayload(buildArgs({
      now: new Date('2026-12-24T06:00:00Z'),
      salesDocumentConfig: { ...CONFIG, headerDates: { enabled: true, timeZone: 'America/Costa_Rica' } },
    }));

    expect(payload.SalesQuotationDate).toBe('2026-12-24T00:00:00');
  });

  it('does not touch delivery and validity end, which keep the close date from the mapping', () => {
    const payload = buildS4QuotationPayload(buildArgs({
      salesDocumentConfig: { ...CONFIG, headerDates: { enabled: true, timeZone: 'America/Costa_Rica' } },
    }));

    expect(payload.RequestedDeliveryDate).toBe('2027-01-31T00:00:00');
    expect(payload.BindingPeriodValidityEndDate).toBe('2027-01-31T00:00:00');
  });

  it('keeps a value the deal mapping already brings', () => {
    const payload = buildS4QuotationPayload(buildArgs({
      mappedDealFields: {
        RequestedDeliveryDate: '2027-01-31T00:00:00',
        PricingDate: '2026-12-01T00:00:00',
        CustomerPurchaseOrderDate: '',
      },
      salesDocumentConfig: { ...CONFIG, headerDates: { enabled: true, timeZone: 'America/Costa_Rica' } },
    }));

    expect(payload.PricingDate).toBe('2026-12-01T00:00:00');
    expect(payload.CustomerPurchaseOrderDate).toBe('2026-12-23T00:00:00');
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['unknown', 'Mars/Olympus'],
  ])('fails with a permanent error when the time zone is %s', (_label, timeZone) => {
    expect(() => buildS4QuotationPayload(buildArgs({
      salesDocumentConfig: { ...CONFIG, headerDates: { enabled: true, timeZone } },
    }))).toThrow(PermanentWebhookError);
  });
});

describe('s4SalesDocument.headerDates in the configuration', () => {
  const read = (value) => new S4SalesDocumentConfigRepository().getSalesDocumentConfig({
    tenantModels: { Configuration: { findOne: () => ({ lean: async () => ({ value }) }) } },
  });

  it.each([
    ['absent', {}],
    ['disabled', { headerDates: { enabled: false, timeZone: 'America/Costa_Rica' } }],
    ['not a boolean true', { headerDates: { enabled: 'true' } }],
    ['not an object', { headerDates: true }],
  ])('is left out of the config when it is %s', async (_label, extra) => {
    expect(await read({ quotationType: 'ZQ01', ...extra })).not.toHaveProperty('headerDates');
  });

  it('keeps the time zone when enabled', async () => {
    expect((await read({ headerDates: { enabled: true, timeZone: ' America/Costa_Rica ' } })).headerDates)
      .toEqual({ enabled: true, timeZone: 'America/Costa_Rica' });
  });

  it('has no default time zone when enabled without one', async () => {
    expect((await read({ headerDates: { enabled: true } })).headerDates)
      .toEqual({ enabled: true, timeZone: null });
  });
});
