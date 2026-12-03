import { buildSapFetchOptions } from '../../../src/application/services/sap-sync-options.service.js';

const DAY = 24 * 60 * 60 * 1000;

const documentConfig = (overrides = {}) => ({
  mode: 'INCREMENTAL',
  intervalMinutes: 5,
  filters: [
    { property: 'UpdateDate', operator: 'ge', isDynamic: true, dynamicType: 'date' },
    { property: 'UpdateTime', operator: 'ge', isDynamic: true, dynamicType: 'time' },
    { property: 'DocumentStatus', operator: 'eq', value: 'bost_Open' },
  ],
  ...overrides,
});

describe('buildSapFetchOptions - dynamicSince catch-up', () => {
  // Local-time constructors on purpose: the builder uses local clock components.
  const monday0700 = new Date(2026, 11, 7, 7, 0, 0);
  const friday1655 = new Date(2026, 11, 4, 16, 55, 0);

  it('reaches back across a weekend gap, with a 30 minute overlap', () => {
    const options = buildSapFetchOptions(documentConfig({ lastRun: friday1655 }), () => monday0700);

    expect(options.dynamicSince).toEqual(new Date(2026, 11, 4, 16, 25, 0));
  });

  it('uses one interval as the overlap when it is longer than 30 minutes', () => {
    const options = buildSapFetchOptions(
      documentConfig({ lastRun: friday1655, intervalMinutes: 60 }),
      () => monday0700
    );

    expect(options.dynamicSince).toEqual(new Date(2026, 11, 4, 15, 55, 0));
  });

  it('caps the lookback at 7 days', () => {
    const lastRun = new Date(2026, 10, 1, 10, 0, 0);
    const options = buildSapFetchOptions(documentConfig({ lastRun }), () => monday0700);

    expect(options.dynamicSince.getTime()).toBe(monday0700.getTime() - 7 * DAY);
  });

  it('never goes later than now minus one interval when lastRun is very recent', () => {
    const lastRun = new Date(monday0700.getTime() - 30 * 1000);
    const options = buildSapFetchOptions(documentConfig({ lastRun }), () => monday0700);

    expect(options.dynamicSince.getTime()).toBeLessThanOrEqual(monday0700.getTime() - 5 * 60000);
    expect(options.dynamicSince.getTime()).toBe(lastRun.getTime() - 30 * 60000);
  });

  it('accepts lastRun as an ISO string', () => {
    const options = buildSapFetchOptions(
      documentConfig({ lastRun: friday1655.toISOString() }),
      () => monday0700
    );

    expect(options.dynamicSince).toEqual(new Date(2026, 11, 4, 16, 25, 0));
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['unparseable', 'not-a-date'],
    ['in the future', new Date(2026, 11, 8, 0, 0, 0)],
  ])('leaves options unchanged when lastRun is %s', (_label, lastRun) => {
    const options = buildSapFetchOptions(documentConfig({ lastRun }), () => monday0700);

    expect(options).not.toHaveProperty('dynamicSince');
  });

  it('leaves options unchanged when the interval is invalid', () => {
    const options = buildSapFetchOptions(
      documentConfig({ lastRun: friday1655, intervalMinutes: 0 }),
      () => monday0700
    );

    expect(options).not.toHaveProperty('dynamicSince');
  });

  it('does not add dynamicSince in FULL mode', () => {
    const options = buildSapFetchOptions(
      documentConfig({ mode: 'FULL', lastRun: friday1655 }),
      () => monday0700
    );

    expect(options).not.toHaveProperty('dynamicSince');
  });

  it('does not add dynamicSince without the date + time dynamic pair', () => {
    const datetimeOnly = documentConfig({
      lastRun: friday1655,
      filters: [{ property: 'UpdateDate', operator: 'ge', isDynamic: true, dynamicType: 'datetime' }],
    });
    const dateOnly = documentConfig({
      lastRun: friday1655,
      filters: [{ property: 'UpdateDate', operator: 'ge', isDynamic: true, dynamicType: 'date' }],
    });

    expect(buildSapFetchOptions(datetimeOnly, () => monday0700)).not.toHaveProperty('dynamicSince');
    expect(buildSapFetchOptions(dateOnly, () => monday0700)).not.toHaveProperty('dynamicSince');
  });
});
