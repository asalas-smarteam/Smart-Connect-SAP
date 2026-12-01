import { buildServiceLayerUrl } from '../../../src/infrastructure/sap/serviceLayerUrlBuilder.js';

describe('buildServiceLayerUrl - DocumentLines is required for deliveries', () => {
  const deliveryConfig = {
    serviceLayerBaseUrl: 'https://sap.example.com',
    serviceLayerPath: '/DeliveryNotes',
    objectType: 'delivery',
    integrationModeName: 'SERVICE_LAYER',
  };

  const deliveryMappings = [
    { sourceField: 'DocEntry', sourceContext: 'businessPartner' },
    { sourceField: 'DocNum', sourceContext: 'businessPartner' },
  ];

  it('adds DocumentLines to the $select even when no mapping asks for it', () => {
    const url = buildServiceLayerUrl(deliveryConfig, deliveryMappings);
    const select = decodeURIComponent(url.split('$select=')[1].split('&')[0]);

    expect(select.split(',')).toEqual(['DocEntry', 'DocNum', 'DocumentLines']);
  });

  it('does not duplicate DocumentLines when it also comes as a mapping', () => {
    const url = buildServiceLayerUrl(deliveryConfig, [
      ...deliveryMappings,
      { sourceField: 'DocumentLines', sourceContext: 'businessPartner' },
    ]);
    const select = decodeURIComponent(url.split('$select=')[1].split('&')[0]);

    expect(select.split(',').filter((field) => field === 'DocumentLines')).toHaveLength(1);
  });

  it('still throws when there is no active mapping', () => {
    expect(() => buildServiceLayerUrl(deliveryConfig, [])).toThrow(
      'At least one active mapping with a valid sourceField is required'
    );
  });
});
