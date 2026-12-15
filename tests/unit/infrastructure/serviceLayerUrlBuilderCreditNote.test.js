import { buildServiceLayerUrl } from '../../../src/infrastructure/sap/serviceLayerUrlBuilder.js';

describe('buildServiceLayerUrl - DocumentLines is required for credit notes', () => {
  const creditNoteConfig = {
    serviceLayerBaseUrl: 'https://sap.example.com',
    serviceLayerPath: '/CreditNotes',
    objectType: 'creditNote',
    integrationModeName: 'SERVICE_LAYER',
  };

  const creditNoteMappings = [
    { sourceField: 'DocEntry', sourceContext: 'businessPartner' },
    { sourceField: 'DocNum', sourceContext: 'businessPartner' },
  ];

  const selectOf = (url) => decodeURIComponent(url.split('$select=')[1].split('&')[0]).split(',');

  it('adds DocumentLines and CancelStatus to the $select even when no mapping asks for them', () => {
    const select = selectOf(buildServiceLayerUrl(creditNoteConfig, creditNoteMappings));

    expect(select).toEqual(['DocEntry', 'DocNum', 'DocumentLines', 'CancelStatus']);
  });

  it('does not duplicate the required fields when they also come as mappings', () => {
    const select = selectOf(
      buildServiceLayerUrl(creditNoteConfig, [
        ...creditNoteMappings,
        { sourceField: 'DocumentLines', sourceContext: 'businessPartner' },
        { sourceField: 'CancelStatus', sourceContext: 'businessPartner' },
      ])
    );

    expect(select.filter((field) => field === 'DocumentLines')).toHaveLength(1);
    expect(select.filter((field) => field === 'CancelStatus')).toHaveLength(1);
  });

  it('still throws when there is no active mapping', () => {
    expect(() => buildServiceLayerUrl(creditNoteConfig, [])).toThrow(
      'At least one active mapping with a valid sourceField is required'
    );
  });

  it('does not add CancelStatus to deliveries or invoices', () => {
    const delivery = buildServiceLayerUrl(
      { ...creditNoteConfig, serviceLayerPath: '/DeliveryNotes', objectType: 'delivery' },
      creditNoteMappings
    );
    expect(selectOf(delivery)).toEqual(['DocEntry', 'DocNum', 'DocumentLines']);
  });
});
