import {
  buildCreditLimitNoticeBody,
  evaluateCreditLimit,
  formatCents,
  parseExchangeRate,
  readCreditExposureFigures,
  toCents,
} from '../../../src/domain/business-partners/s4-credit-limit-notice.service.js';

const EXPOSURE_ROW = {
  BusinessPartner: '100053',
  CreditSegment: 'SEG1',
  CreditSegmentCurrency: 'USD',
  CreditLimitIsZero: false,
  CreditLimitAmount: '3000.0000',
  StaticCreditExposureAmount: '1500.0000',
  DynamicCreditExposureAmount: '1000.0000',
};

describe('toCents', () => {
  it('parses decimal strings and numbers into integer cents without float noise', () => {
    expect(toCents('3000.0000')).toBe(300000);
    expect(toCents('1.005')).toBe(101);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(12)).toBe(1200);
    expect(toCents('-500.50')).toBe(-50050);
  });

  it('returns null for anything that is not a finite number', () => {
    expect(toCents('')).toBeNull();
    expect(toCents('   ')).toBeNull();
    expect(toCents(null)).toBeNull();
    expect(toCents(undefined)).toBeNull();
    expect(toCents('abc')).toBeNull();
    expect(toCents(Number.NaN)).toBeNull();
    expect(toCents({})).toBeNull();
  });
});

describe('formatCents', () => {
  it('uses a thousands separator and two decimals', () => {
    expect(formatCents(120000)).toBe('1,200.00');
    expect(formatCents(5)).toBe('0.05');
    expect(formatCents(123456789)).toBe('1,234,567.89');
    expect(formatCents(-50000)).toBe('-500.00');
  });
});

describe('readCreditExposureFigures', () => {
  it('computes limit - static - dynamic from CreditLimitAmount', () => {
    expect(readCreditExposureFigures([EXPOSURE_ROW])).toEqual({
      outcome: 'ok',
      currency: 'USD',
      limitCents: 300000,
      usedCents: 250000,
      availableCents: 50000,
    });
  });

  it('reports a customer without a credit account (empty list)', () => {
    expect(readCreditExposureFigures([])).toEqual({ outcome: 'no_credit_account' });
    expect(readCreditExposureFigures(null)).toEqual({ outcome: 'no_credit_account' });
  });

  it('does not sum when the segment returns more than one row', () => {
    expect(readCreditExposureFigures([EXPOSURE_ROW, EXPOSURE_ROW]))
      .toEqual({ outcome: 'ambiguous_exposure', rows: 2 });
  });

  it('flags a row without a currency or with unreadable amounts', () => {
    expect(readCreditExposureFigures([{ ...EXPOSURE_ROW, CreditSegmentCurrency: '' }]).outcome)
      .toBe('invalid_exposure');
    expect(readCreditExposureFigures([{ ...EXPOSURE_ROW, CreditLimitAmount: undefined }]).outcome)
      .toBe('invalid_exposure');
    expect(readCreditExposureFigures([{ ...EXPOSURE_ROW, DynamicCreditExposureAmount: 'x' }]).outcome)
      .toBe('invalid_exposure');
  });

  it('keeps a zero limit as a real account', () => {
    const figures = readCreditExposureFigures([{
      ...EXPOSURE_ROW,
      CreditLimitAmount: '0.0000',
      StaticCreditExposureAmount: '0.0000',
      DynamicCreditExposureAmount: '0.0000',
    }]);

    expect(figures).toMatchObject({ outcome: 'ok', limitCents: 0, availableCents: 0 });
  });
});

describe('parseExchangeRate', () => {
  it('reads the rate and the ISO date', () => {
    expect(parseExchangeRate({ AbsoluteExchangeRate: '60.25000', ExchangeRateEffectiveDate: '2026-07-28T00:00:00' }))
      .toEqual({ rate: 60.25, date: '2026-07-28' });
  });

  it('reads an OData v2 /Date(ms)/ value', () => {
    expect(parseExchangeRate({ AbsoluteExchangeRate: '2', ExchangeRateEffectiveDate: '/Date(1785196800000)/' }))
      .toEqual({ rate: 2, date: '2026-07-28' });
  });

  it('keeps a valid rate whose date is unreadable', () => {
    expect(parseExchangeRate({ AbsoluteExchangeRate: '2', ExchangeRateEffectiveDate: 'soon' }))
      .toEqual({ rate: 2, date: null });
  });

  it.each([undefined, null, {}, { AbsoluteExchangeRate: '' }, { AbsoluteExchangeRate: '0' },
    { AbsoluteExchangeRate: '-3' }, { AbsoluteExchangeRate: 'abc' }, { AbsoluteExchangeRate: 'Infinity' }])(
    'rejects an unusable rate (%j)',
    (row) => {
      expect(parseExchangeRate(row)).toBeNull();
    }
  );
});

describe('evaluateCreditLimit', () => {
  const figures = { outcome: 'ok', currency: 'USD', limitCents: 300000, usedCents: 250000, availableCents: 50000 };

  it('warns when the amount is above the available credit', () => {
    expect(evaluateCreditLimit({ figures, amountCents: 120000, currency: 'USD' }))
      .toEqual({ exceeds: true, converted: false, amountInSegmentCents: 120000, excessCents: 70000 });
  });

  it('does not warn when the amount is within the available credit', () => {
    expect(evaluateCreditLimit({ figures, amountCents: 40000, currency: 'USD' }).exceeds).toBe(false);
  });

  it('does not warn when the amount equals the available credit exactly', () => {
    expect(evaluateCreditLimit({ figures, amountCents: 50000, currency: 'USD' }).exceeds).toBe(false);
  });

  it('warns one cent above the available credit', () => {
    expect(evaluateCreditLimit({ figures, amountCents: 50001, currency: 'USD' }))
      .toMatchObject({ exceeds: true, excessCents: 1 });
  });

  it('warns on a zero limit when the amount is positive', () => {
    const zero = { ...figures, limitCents: 0, usedCents: 0, availableCents: 0 };

    expect(evaluateCreditLimit({ figures: zero, amountCents: 1, currency: 'USD' }).exceeds).toBe(true);
  });

  it('never warns for a zero amount, even when the available credit is negative', () => {
    const overdrawn = { ...figures, availableCents: -100 };

    expect(evaluateCreditLimit({ figures: overdrawn, amountCents: 0, currency: 'USD' }).exceeds).toBe(false);
  });

  it('converts a foreign amount with the rate (units of the document currency per 1 segment unit)', () => {
    expect(evaluateCreditLimit({ figures, amountCents: 7230000, currency: 'DOP', rate: 60.25 }))
      .toEqual({ exceeds: true, converted: true, amountInSegmentCents: 120000, excessCents: 70000 });
  });
});

describe('buildCreditLimitNoticeBody', () => {
  const figures = { outcome: 'ok', currency: 'USD', limitCents: 300000, usedCents: 250000, availableCents: 50000 };

  it('states the facts in the segment currency, without internal codes', () => {
    const body = buildCreditLimitNoticeBody({
      quotationNumber: 'TD10007321',
      figures,
      amountCents: 120000,
      currency: 'USD',
      evaluation: evaluateCreditLimit({ figures, amountCents: 120000, currency: 'USD' }),
    });

    expect(body).toBe(
      '<p><strong>Aviso de crédito:</strong> el monto de esta cotización supera el crédito disponible del cliente. '
      + 'La cotización sí se creó en SAP (número TD10007321).</p>'
      + '<p>Monto de la cotización (sin impuestos): USD 1,200.00</p>'
      + '<p>Límite de crédito: USD 3,000.00</p>'
      + '<p>Crédito usado: USD 2,500.00</p>'
      + '<p>Crédito disponible: USD 500.00</p>'
      + '<p>Se pasa por: USD 700.00</p>'
      + '<p>Consulta con cuentas por cobrar antes de continuar con este cliente.</p>'
    );
  });

  it('adds the conversion line with the rate and its date', () => {
    const evaluation = evaluateCreditLimit({ figures, amountCents: 7230000, currency: 'DOP', rate: 60.25 });
    const body = buildCreditLimitNoticeBody({
      quotationNumber: 'TD10007321',
      figures,
      amountCents: 7230000,
      currency: 'DOP',
      evaluation,
      exchangeRate: { rate: 60.25, date: '2026-07-28' },
    });

    expect(body).toContain('<p>Monto de la cotización (sin impuestos): USD 1,200.00</p>');
    expect(body).toContain(
      '<p>El monto original es DOP 72,300.00; se convirtió a USD con la tasa de SAP de 60.25 DOP por 1 USD, vigente al 2026-07-28.</p>'
    );
  });

  it('omits the date when SAP gave none and the number when it is unknown', () => {
    const evaluation = evaluateCreditLimit({ figures, amountCents: 7230000, currency: 'DOP', rate: 60.25 });
    const body = buildCreditLimitNoticeBody({
      quotationNumber: null,
      figures,
      amountCents: 7230000,
      currency: 'DOP',
      evaluation,
      exchangeRate: { rate: 60.25, date: null },
    });

    expect(body).toContain('La cotización sí se creó en SAP.</p>');
    expect(body).toContain('60.25 DOP por 1 USD.</p>');
  });

  it('escapes HTML in the quotation number', () => {
    const figs = figures;
    const body = buildCreditLimitNoticeBody({
      quotationNumber: '<b>1</b>',
      figures: figs,
      amountCents: 120000,
      currency: 'USD',
      evaluation: evaluateCreditLimit({ figures: figs, amountCents: 120000, currency: 'USD' }),
    });

    expect(body).toContain('&lt;b&gt;1&lt;/b&gt;');
    expect(body).not.toContain('<b>1</b>');
  });
});
