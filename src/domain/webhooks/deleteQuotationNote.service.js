import { toNonEmptyString } from '#shared/utils/string.utils.js';
import { escapeHtml } from '#domain/webhooks/sellerFailureNote.service.js';

// The notes the deal receives from the deleteQuotation flow (neutral Spanish, simple HTML
// paragraphs like every other deal note). Pure on purpose: the wording is what has to be
// reviewable without starting anything.
//
// Only fixed facts are worded here. The cause of a SAP rejection is NEVER guessed from the text of
// the error (the SAP answer for "the quotation has a follow-up document" was not verified); SAP's
// own message is shown instead.

function paragraph(text) {
  return `<p>${text}</p>`;
}

function withNumber(documentNumber) {
  const number = toNonEmptyString(documentNumber);

  return number ? ` ${escapeHtml(number)}` : '';
}

export function buildQuotationDeletedNote({ documentNumber } = {}) {
  return paragraph(
    `La cotización${withNumber(documentNumber)} se eliminó en SAP. Para crear otra, vuelve a enviar el negocio.`
  );
}

export function buildNoQuotationToDeleteNote() {
  return paragraph(
    'Este negocio no tiene una cotización creada en SAP, no hay nada que eliminar.'
  );
}

export function buildDeleteRejectedNote({ documentNumber, sapMessage } = {}) {
  const message = toNonEmptyString(sapMessage);

  return paragraph(
    `SAP no permitió eliminar la cotización${withNumber(documentNumber)}. La cotización sigue activa en SAP.`
  ) + (message ? paragraph(`Mensaje de SAP: ${escapeHtml(message)}`) : '');
}

// HTTP 412 on the DELETE: the quotation changed after it was read, and the ETag is never forced.
export function buildDeleteConflictNote({ documentNumber } = {}) {
  return paragraph(
    `La cotización${withNumber(documentNumber)} se modificó en SAP mientras se intentaba eliminar y sigue activa. Intenta eliminarla de nuevo.`
  );
}

// Final note, only after the retries were exhausted.
export function buildSapUnavailableNote() {
  return paragraph(
    'SAP no respondió. La cotización sigue activa en SAP. Intenta eliminarla más tarde.'
  );
}

// Final note when a create/update of the same deal was still running on every attempt.
export function buildDeleteInProgressNote() {
  return paragraph(
    'La cotización se está creando o actualizando en SAP y no se pudo eliminar. Sigue activa. Intenta eliminarla de nuevo en unos minutos.'
  );
}

export default {
  buildQuotationDeletedNote,
  buildNoQuotationToDeleteNote,
  buildDeleteRejectedNote,
  buildDeleteConflictNote,
  buildSapUnavailableNote,
  buildDeleteInProgressNote,
};
