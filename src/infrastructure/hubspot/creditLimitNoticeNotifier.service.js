// Leaves the credit limit notice on the HubSpot deal.
//
// Same pair (`createNote` + `associateObjectsDefault`) and same gate (`requireMessageHS`) as the
// other deal notes (see lineItemPriceNoteNotifier). Unlike that one it reports WHY nothing was
// written, because the caller records it in the audit trail.
//
// Hard rule, like its siblings: it NEVER throws. It runs after the quotation exists and is linked;
// a HubSpot hiccup here must not turn a created quotation into a failed event.
//
// Resolves { written: true, reason: null } or { written: false, reason, error? } with reason one of
// 'notes_disabled' | 'missing_input' | 'error'.
export function buildNotifyCreditLimitNotice({
  hubspotClient,
  getWebhookFailureNotificationConfig,
  logger = { warn: () => {}, error: () => {} },
}) {
  return async function notifyCreditLimitNotice({
    tenantModels,
    tenantKey = null,
    token,
    dealId,
    body,
  }) {
    try {
      if (!body || !token || !dealId) {
        return { written: false, reason: 'missing_input' };
      }

      const config = await getWebhookFailureNotificationConfig({ tenantModels });

      if (!config.requireMessageHS) {
        return { written: false, reason: 'notes_disabled' };
      }

      const note = await hubspotClient.createNote(token, { body });
      await hubspotClient.associateObjectsDefault(token, 'note', note.id, 'deal', dealId);

      return { written: true, reason: null };
    } catch (error) {
      logger.error?.({
        msg: 'Failed to write the credit limit notice to the HubSpot deal',
        tenantKey,
        dealId,
        error: error.message,
      });

      return { written: false, reason: 'error', error: error.message };
    }
  };
}

export default { buildNotifyCreditLimitNotice };
