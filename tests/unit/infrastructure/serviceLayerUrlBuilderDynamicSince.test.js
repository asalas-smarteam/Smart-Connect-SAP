import { buildServiceLayerUrl } from '../../../src/infrastructure/sap/serviceLayerUrlBuilder.js';

const baseConfig = {
  serviceLayerBaseUrl: 'https://sap.example.com',
  serviceLayerPath: '/Invoices',
  objectType: 'invoice',
  integrationModeName: 'SERVICE_LAYER',
  intervalMinutes: 5,
  filters: [
    { property: 'DocumentStatus', operator: 'eq', value: 'bost_Open' },
    { property: 'UpdateDate', operator: 'ge', isDynamic: true, dynamicType: 'date' },
    { property: 'UpdateTime', operator: 'ge', isDynamic: true, dynamicType: 'time' },
  ],
};
const mappings = [{ sourceField: 'DocEntry', sourceContext: 'businessPartner' }];

const filterOf = (url) => decodeURIComponent(url.split('$filter=')[1].split('&')[0]);

describe('buildServiceLayerUrl - dynamicSince combined date/time condition', () => {
  const now = new Date(2026, 11, 7, 7, 0, 0);

  it('keeps the URL identical when dynamicSince is absent', () => {
    const url = buildServiceLayerUrl(baseConfig, mappings, { now, dynamicIntervalMinutes: 5 });

    expect(filterOf(url)).toBe(
      "DocumentStatus eq 'bost_Open' and UpdateDate ge 2026-12-07T00:00:00Z and UpdateTime ge '06:55:00'"
    );
  });

  it('replaces the date and time conditions with one combined condition (Friday 16:55 sample)', () => {
    const url = buildServiceLayerUrl(baseConfig, mappings, {
      now,
      dynamicIntervalMinutes: 5,
      dynamicSince: new Date(2026, 11, 4, 16, 50, 0),
    });

    expect(filterOf(url)).toBe(
      "DocumentStatus eq 'bost_Open' and (UpdateDate gt 2026-12-04T00:00:00Z or (UpdateDate eq 2026-12-04T00:00:00Z and UpdateTime ge '16:50:00'))"
    );
  });

  it('places the combined condition where the first dynamic filter was and stays encoded', () => {
    const config = { ...baseConfig, filters: [baseConfig.filters[1], baseConfig.filters[0], baseConfig.filters[2]] };
    const since = new Date(2026, 11, 4, 16, 50, 0);
    const url = buildServiceLayerUrl(config, mappings, { now, dynamicIntervalMinutes: 5, dynamicSince: since });

    expect(filterOf(url)).toBe(
      "(UpdateDate gt 2026-12-04T00:00:00Z or (UpdateDate eq 2026-12-04T00:00:00Z and UpdateTime ge '16:50:00')) and DocumentStatus eq 'bost_Open'"
    );
    expect(url).toContain(`$filter=${encodeURIComponent(filterOf(url))}`);
  });

  it('ignores dynamicSince when only one of date/time is dynamic', () => {
    const config = { ...baseConfig, filters: baseConfig.filters.slice(0, 2) };
    const options = { now, dynamicIntervalMinutes: 5 };
    const withSince = buildServiceLayerUrl(config, mappings, {
      ...options,
      dynamicSince: new Date(2026, 11, 4, 16, 50, 0),
    });

    expect(withSince).toBe(buildServiceLayerUrl(config, mappings, options));
  });

  it('ignores an invalid dynamicSince', () => {
    const options = { now, dynamicIntervalMinutes: 5 };
    const url = buildServiceLayerUrl(baseConfig, mappings, { ...options, dynamicSince: new Date('x') });

    expect(url).toBe(buildServiceLayerUrl(baseConfig, mappings, options));
  });
});
