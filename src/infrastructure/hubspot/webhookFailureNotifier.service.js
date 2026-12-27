import { buildSellerFailureNote } from '#domain/webhooks/sellerFailureNote.service.js';

// Best-effort side effect run after a webhook event permanently fails: it must
// never throw back into the caller, or a HubSpot hiccup here would corrupt the
// retry bookkeeping (`markFailed`) that already happened.
export function buildNotifyWebhookFailure({
  hubspotClient,
  hubspotWebhookAdapter,
  getWebhookFailureNotificationConfig,
  resolveEventPayload,
  logger,
}) {
  // `revertStage: false` lo usa el aviso de fallo PARCIAL (el documento sí se creó
  // en SAP, pero algún ContactEmployee fue rechazado): ahí la nota es válida pero
  // devolver el deal a una etapa anterior mentiría sobre el estado del documento.
  // Default true para no cambiar el camino de fallo definitivo, que sí debe moverla.
  return async function notifyWebhookFailure({
    event,
    lastError,
    error = null,
    tenantModels,
    portalId,
    revertStage = true,
    // A body the caller already worded (deal note of a flow that owns its texts). Used verbatim:
    // it skips the seller-note translation, which only knows the creation failures.
    noteBody = null,
  }) {
    try {
      const config = await getWebhookFailureNotificationConfig({ tenantModels });

      if (!config.requireMessageHS) {
        return;
      }

      const { deal } = resolveEventPayload(event);
      const dealId = deal?.hs_object_id;

      if (!dealId) {
        logger.warn({
          msg: 'Webhook failure note skipped: no dealId in event payload',
          eventId: String(event?._id),
        });
        return;
      }

      const resolved = await hubspotWebhookAdapter.resolveAccessTokenForPortal({
        tenantModels,
        portalId,
      });

      if (!resolved?.token) {
        logger.warn({
          msg: 'Webhook failure note skipped: no HubSpot credentials for tenant',
          eventId: String(event?._id),
        });
        return;
      }

      // Opt-in per tenant. Off (default): the body is `lastError`, as always. On: the seller version
      // when the failure is one it covers; any other failure keeps `lastError`.
      const sellerNote = noteBody === null && config.sellerFailureNotes === true
        ? buildSellerFailureNote({ error, lastError })
        : null;
      const note = await hubspotClient.createNote(resolved.token, {
        body: noteBody ?? sellerNote?.body ?? lastError,
      });
      await hubspotClient.associateObjectsDefault(resolved.token, 'note', note.id, 'deal', dealId);

      if (revertStage && config.requiereReturnStage && config.stageToReturned) {
        await hubspotClient.updateDeal(resolved.token, dealId, {
          properties: { dealstage: config.stageToReturned },
        });
      }
    } catch (error) {
      logger.error({
        msg: 'Failed to notify webhook failure to HubSpot',
        eventId: String(event?._id),
        error: error.message,
      });
    }
  };
}

export default { buildNotifyWebhookFailure };
