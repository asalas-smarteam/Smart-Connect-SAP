import { buildLineItemPriceNoteBody } from '../../../src/domain/prices/lineItemPriceNote.service.js';

const SALES_AREA = { salesOrganization: 'FQCR', distributionChannel: '01', division: null };

describe('buildLineItemPriceNoteBody', () => {
  it('devuelve null cuando todo se valorizó y el cliente tiene idsap', () => {
    expect(buildLineItemPriceNoteBody({
      customer: '105049',
      salesArea: SALES_AREA,
      priceListType: 'ZC',
      updatedCount: 2,
    })).toBeNull();
  });

  it('con cliente nuevo escribe la nota aunque todo se haya valorizado', () => {
    const body = buildLineItemPriceNoteBody({
      newCustomer: true,
      salesArea: SALES_AREA,
      priceListType: 'ZD',
      updatedCount: 2,
    });

    expect(body).toContain('cliente nuevo');
    expect(body).toContain('lista de precios por defecto ZD');
    expect(body).toContain('FQCR/01');
    expect(body).not.toContain('Cliente SAP');
  });

  it('con cliente nuevo y líneas sin precio mantiene la lista de saltadas y agrega el aviso', () => {
    const body = buildLineItemPriceNoteBody({
      newCustomer: true,
      salesArea: SALES_AREA,
      priceListType: 'ZD',
      updatedCount: 1,
      skippedLineItems: [{ itemCode: '999', reason: 'sin precio' }],
    });

    expect(body).toContain('actualización parcial');
    expect(body).toContain('<strong>999</strong>');
    expect(body).toContain('lista de precios por defecto ZD');
  });

  it('con cliente nuevo y fallo total agrega el aviso al motivo', () => {
    const body = buildLineItemPriceNoteBody({
      newCustomer: true,
      salesArea: SALES_AREA,
      priceListType: 'ZD',
      fatalErrorMessage: 'boom',
    });

    expect(body).toContain('no se pudieron actualizar');
    expect(body).toContain('boom');
    expect(body).toContain('lista de precios por defecto ZD');
  });
});
