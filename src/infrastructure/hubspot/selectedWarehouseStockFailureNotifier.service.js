// Leaves a note on the HubSpot deal when the selected-warehouse stock sync fails, so the
// advisor sees the SAP error without reading logs.
//
// Same note mechanics and the same config key (`requireMessageHS`) as
// `notifyWebhookFailure` / `notifyLineItemPriceOutcome`: `createNote` + associate to the deal.
// Same hard rule as them: it NEVER throws. The caller already decided the result (an error
// response so HubSpot retries); a note failure must not mask the original error.
//
// The note is written once: only on the LAST delivery attempt. Earlier attempts write nothing,
// so HubSpot retries do not stack duplicate notes. Mirrors the integration's own pattern of
// notifying only when retries are exhausted (`ProcessWebhookDealEventBatch.handleProcessingError`,
// `shouldRetry` false -> `notifyWebhookFailure`).

// UNVERIFIED: the real number of HubSpot webhook delivery attempts has not been confirmed;
// logs showed `attemptNumber` up to 9 (0-based), hence 10. Confirm it before relying on the
// note appearing, and adjust here (or pass `maxAttempts`).
export const SELECTED_WAREHOUSE_STOCK_MAX_ATTEMPTS = 10;

// HubSpot's `attemptNumber` is 0-based. Exact match (not `>=`) keeps the note to one write
// even if HubSpot were to deliver past the configured maximum.
export function isLastAttempt(
  attemptNumber,
  maxAttempts = SELECTED_WAREHOUSE_STOCK_MAX_ATTEMPTS
) {
  if (attemptNumber === null || attemptNumber === undefined || attemptNumber === '') {
    return false;
  }
  const attempt = Number(attemptNumber);
  return Number.isInteger(attempt) && attempt + 1 === maxAttempts;
}

function buildNoteBody({ errorMessage, warehouseCode, lineItemId }) {
  return [
    '<p>The stock of the selected warehouse could not be updated.</p>',
    `<p>Warehouse: ${warehouseCode ?? 'n/a'}<br>Line item: ${lineItemId ?? 'n/a'}</p>`,
    `<p>SAP error: ${errorMessage}</p>`,
    '<p>The stock field was cleared to avoid showing the previous warehouse number. '
      + 'Reselect the warehouse to retry.</p>',
  ].join('');
}

export function buildNotifySelectedWarehouseStockFailure({
  hubspotClient,
  getWebhookFailureNotificationConfig,
  logger = { warn: () => {}, error: () => {} },
  maxAttempts = SELECTED_WAREHOUSE_STOCK_MAX_ATTEMPTS,
}) {
  return async function notifySelectedWarehouseStockFailure({
    tenantModels,
    tenantKey = null,
    token,
    dealId,
    error,
    warehouseCode,
    lineItemId,
    attemptNumber,
  }) {
    try {
      if (!isLastAttempt(attemptNumber, maxAttempts)) {
        return;
      }

      if (!dealId || !token) {
        logger.warn?.({
          msg: 'Selected warehouse stock failure note skipped: missing deal id or credentials',
          tenantKey,
          lineItemId,
        });
        return;
      }

      const config = await getWebhookFailureNotificationConfig({ tenantModels });

      if (!config.requireMessageHS) {
        return;
      }

      const errorMessage = error?.message ?? String(error ?? 'Unknown error');
      const note = await hubspotClient.createNote(token, {
        body: buildNoteBody({ errorMessage, warehouseCode, lineItemId }),
      });
      await hubspotClient.associateObjectsDefault(token, 'note', note.id, 'deal', dealId);
    } catch (noteError) {
      logger.error?.({
        msg: 'Failed to write the selected warehouse stock failure note to the HubSpot deal',
        tenantKey,
        dealId,
        error: noteError.message,
      });
    }
  };
}

export default { buildNotifySelectedWarehouseStockFailure, isLastAttempt };
