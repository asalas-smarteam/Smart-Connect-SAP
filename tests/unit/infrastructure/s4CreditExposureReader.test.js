import { jest } from '@jest/globals';
import { S4CreditExposureReader } from '../../../src/infrastructure/sap/customers/S4CreditExposureReader.js';

function buildReader(response) {
  const request = jest.fn().mockResolvedValue(response);

  return { request, reader: new S4CreditExposureReader({ transport: { request } }) };
}

describe('S4CreditExposureReader', () => {
  it('requires a transport', () => {
    expect(() => new S4CreditExposureReader({})).toThrow('transport is required');
  });

  describe('readCreditExposure', () => {
    it('reads the exposure row of the customer and segment', async () => {
      const row = { BusinessPartner: '100053', CreditLimitAmount: '3000.0000' };
      const { request, reader } = buildReader([row]);

      await expect(reader.readCreditExposure({ cardCode: '100053', creditSegment: 'SEG1' })).resolves.toEqual([row]);

      expect(request).toHaveBeenCalledTimes(1);
      const call = request.mock.calls[0][0];
      expect(call.method).toBe('get');
      expect(call.path).toBe('/UI_CREDITEXPOSURE_DISPLAY/CreditExposure');
      expect(decodeURIComponent(call.query.$filter))
        .toBe("BusinessPartner eq '100053' and CreditSegment eq 'SEG1'");
    });

    it("doubles single quotes in the filter values", async () => {
      const { request, reader } = buildReader([]);

      await reader.readCreditExposure({ cardCode: "A'B", creditSegment: "S'1" });

      expect(decodeURIComponent(request.mock.calls[0][0].query.$filter))
        .toBe("BusinessPartner eq 'A''B' and CreditSegment eq 'S''1'");
    });

    it('returns an empty list for a customer without a credit account', async () => {
      const { reader } = buildReader([]);

      await expect(reader.readCreditExposure({ cardCode: '1', creditSegment: 'S' })).resolves.toEqual([]);
    });

    it.each([
      [{ results: [{ a: 1 }] }, [{ a: 1 }]],
      [{ value: [{ a: 2 }] }, [{ a: 2 }]],
      [null, []],
      [{}, []],
    ])('normalizes the response shape %j', async (response, expected) => {
      const { reader } = buildReader(response);

      await expect(reader.readCreditExposure({ cardCode: '1', creditSegment: 'S' })).resolves.toEqual(expected);
    });

    it('lets a transport failure surface', async () => {
      const request = jest.fn().mockRejectedValue(new Error('boom'));
      const reader = new S4CreditExposureReader({ transport: { request } });

      await expect(reader.readCreditExposure({ cardCode: '1', creditSegment: 'S' })).rejects.toThrow('boom');
    });
  });

  describe('readExchangeRate', () => {
    it('asks for the latest type M rate between the two currencies', async () => {
      const row = { AbsoluteExchangeRate: '60.25000' };
      const { request, reader } = buildReader([row]);

      await expect(reader.readExchangeRate({ sourceCurrency: 'DOP', targetCurrency: 'USD' })).resolves.toEqual(row);

      const call = request.mock.calls[0][0];
      expect(call.path).toBe('/FAC_CURRENCY_EXCHANGE_RATE_SRV/C_CrcyExchangeRateTrend');
      expect(decodeURIComponent(call.query.$filter))
        .toBe("SourceCurrency eq 'DOP' and TargetCurrency eq 'USD' and ExchangeRateType eq 'M'");
      expect(decodeURIComponent(call.query.$orderby)).toBe('ExchangeRateEffectiveDate desc');
      expect(call.query.$top).toBe(1);
    });

    it('returns null when SAP has no rate', async () => {
      const { reader } = buildReader([]);

      await expect(reader.readExchangeRate({ sourceCurrency: 'DOP', targetCurrency: 'USD' })).resolves.toBeNull();
    });
  });

  describe('readQuotationTotals', () => {
    it('reads only the amount, the currency and the credit check status of the quotation', async () => {
      const entity = { TotalNetAmount: '1200.00', TransactionCurrency: 'USD', TotalCreditCheckStatus: '' };
      const { request, reader } = buildReader(entity);

      await expect(reader.readQuotationTotals({ quotationId: 'TD1' })).resolves.toEqual(entity);

      const call = request.mock.calls[0][0];
      expect(call.method).toBe('get');
      expect(call.path).toBe("/API_SALES_QUOTATION_SRV/A_SalesQuotation('TD1')");
      expect(call.query.$select).toBe('TotalNetAmount,TransactionCurrency,TotalCreditCheckStatus');
    });

    it('requires an id', async () => {
      const { reader } = buildReader({});

      await expect(reader.readQuotationTotals({ quotationId: ' ' })).rejects.toThrow('quotation id is required');
    });
  });
});
