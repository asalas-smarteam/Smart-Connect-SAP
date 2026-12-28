import { jest } from '@jest/globals';
import { S4ExchangeRateReader } from '../../../src/infrastructure/sap/currency/S4ExchangeRateReader.js';

describe('S4ExchangeRateReader', () => {
  it('requires a transport', () => {
    expect(() => new S4ExchangeRateReader({})).toThrow('transport is required');
  });

  it('asks for the latest type M rate between the two currencies', async () => {
    const row = { AbsoluteExchangeRate: '60.25000' };
    const request = jest.fn().mockResolvedValue([row]);
    const reader = new S4ExchangeRateReader({ transport: { request } });

    await expect(reader.readExchangeRate({ sourceCurrency: 'DOP', targetCurrency: 'USD' })).resolves.toEqual(row);

    const call = request.mock.calls[0][0];
    expect(call.path).toBe('/FAC_CURRENCY_EXCHANGE_RATE_SRV/C_CrcyExchangeRateTrend');
    expect(decodeURIComponent(call.query.$filter))
      .toBe("SourceCurrency eq 'DOP' and TargetCurrency eq 'USD' and ExchangeRateType eq 'M'");
    expect(decodeURIComponent(call.query.$orderby)).toBe('ExchangeRateEffectiveDate desc');
    expect(call.query.$top).toBe(1);
  });

  it('accepts the wrapped collection shapes and returns null when SAP has no rate', async () => {
    const wrapped = new S4ExchangeRateReader({ transport: { request: async () => ({ results: [{ a: 1 }] }) } });
    const odata = new S4ExchangeRateReader({ transport: { request: async () => ({ value: [{ a: 2 }] }) } });
    const empty = new S4ExchangeRateReader({ transport: { request: async () => [] } });

    await expect(wrapped.readExchangeRate({ sourceCurrency: 'A', targetCurrency: 'B' })).resolves.toEqual({ a: 1 });
    await expect(odata.readExchangeRate({ sourceCurrency: 'A', targetCurrency: 'B' })).resolves.toEqual({ a: 2 });
    await expect(empty.readExchangeRate({ sourceCurrency: 'A', targetCurrency: 'B' })).resolves.toBeNull();
  });
});
