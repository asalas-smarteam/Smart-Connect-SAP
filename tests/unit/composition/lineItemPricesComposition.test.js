import { buildLineItemPriceControllerDependencies } from '../../../src/composition/line-item-prices.composition.js';
import { LineItemPriceWebhookPayloadAdapter } from '../../../src/infrastructure/webhook/LineItemPriceWebhookPayloadAdapter.js';
import { SelectedWarehouseStockWebhookService } from '../../../src/infrastructure/webhook/selectedWarehouseStockWebhook.service.js';
import SyncSelectedWarehouseStock from '../../../src/application/use-cases/SyncSelectedWarehouseStock.js';

describe('line-item-prices.composition selected warehouse stock wiring', () => {
  it('exposes a webhook adapter that carries the selected warehouse stock service', () => {
    const { webhookPayload } = buildLineItemPriceControllerDependencies();

    expect(webhookPayload).toBeInstanceOf(LineItemPriceWebhookPayloadAdapter);
    expect(webhookPayload.selectedWarehouseStockService).toBeInstanceOf(
      SelectedWarehouseStockWebhookService
    );
  });

  it('wires the service with the real use case and failure notifier, not empty objects', () => {
    const service = buildLineItemPriceControllerDependencies().webhookPayload
      .selectedWarehouseStockService;

    expect(service.syncSelectedWarehouseStock).toBeInstanceOf(SyncSelectedWarehouseStock);
    expect(typeof service.syncSelectedWarehouseStock.credentialRepository.resolveHubspotCredentials)
      .toBe('function');
    expect(typeof service.syncSelectedWarehouseStock.sapPriceClient).toBe('object');
    expect(typeof service.syncSelectedWarehouseStock.hubspotPriceClient.updateLineItemProperties)
      .toBe('function');
    expect(typeof service.configRepository.getConfig).toBe('function');
    expect(typeof service.notifyFailure).toBe('function');
  });

  it('keeps an injected webhook payload untouched', () => {
    const webhookPayload = { preparePayload: () => null };

    expect(buildLineItemPriceControllerDependencies({ webhookPayload }).webhookPayload)
      .toBe(webhookPayload);
  });
});
