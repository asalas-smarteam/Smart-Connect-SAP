import {
  buildDeleteConflictNote,
  buildDeleteInProgressNote,
  buildDeleteRejectedNote,
  buildNoQuotationToDeleteNote,
  buildQuotationDeletedNote,
  buildSapUnavailableNote,
} from '../../../src/domain/webhooks/deleteQuotationNote.service.js';

describe('deleteQuotationNote', () => {
  it('words the success note with the quotation number', () => {
    expect(buildQuotationDeletedNote({ documentNumber: '8808' })).toBe(
      '<p>La cotización 8808 se eliminó en SAP. Para crear otra, vuelve a enviar el negocio.</p>'
    );
  });

  it('words the "nothing to delete" note', () => {
    expect(buildNoQuotationToDeleteNote()).toBe(
      '<p>Este negocio no tiene una cotización creada en SAP, no hay nada que eliminar.</p>'
    );
  });

  it('words the rejection note with SAP\'s message, escaped, without guessing the cause', () => {
    const note = buildDeleteRejectedNote({ documentNumber: 'AB1', sapMessage: 'Falla <b>&</b>' });

    expect(note).toBe(
      '<p>SAP no permitió eliminar la cotización AB1. La cotización sigue activa en SAP.</p>'
      + '<p>Mensaje de SAP: Falla &lt;b&gt;&amp;&lt;/b&gt;</p>'
    );
  });

  it('omits the SAP line when there is no message', () => {
    expect(buildDeleteRejectedNote({ documentNumber: '1', sapMessage: '  ' })).not.toContain('Mensaje de SAP');
  });

  it('words the outage, conflict and in-progress notes', () => {
    expect(buildSapUnavailableNote()).toBe(
      '<p>SAP no respondió. La cotización sigue activa en SAP. Intenta eliminarla más tarde.</p>'
    );
    expect(buildDeleteConflictNote({ documentNumber: '1' })).toContain('se modificó en SAP');
    expect(buildDeleteInProgressNote()).toContain('Sigue activa');
  });

  it('uses the tuteo, never the voseo', () => {
    const all = [
      buildQuotationDeletedNote({ documentNumber: '1' }),
      buildNoQuotationToDeleteNote(),
      buildDeleteRejectedNote({ documentNumber: '1', sapMessage: 'x' }),
      buildDeleteConflictNote({ documentNumber: '1' }),
      buildSapUnavailableNote(),
      buildDeleteInProgressNote(),
    ].join(' ');

    expect(all).not.toMatch(/\b(vení|enviá|intentá|podés|tenés|volvé)\b/i);
  });
});
