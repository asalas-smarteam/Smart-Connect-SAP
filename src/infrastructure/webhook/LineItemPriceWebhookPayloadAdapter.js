import lineItemPriceWebhookService from './lineItemPriceWebhook.service.js';
import dealPriceListLineItemPriceWebhookService from './dealPriceListLineItemPriceWebhook.service.js';
import LineItemPriceStrategyFactory from '#domain/prices/line-item-price-strategy.factory.js';
import LineItemPriceStrategyConfigRepository from '#infrastructure/config/LineItemPriceStrategyConfigRepository.js';
import logger from '../logger/logger.js';

export class LineItemPriceWebhookPayloadAdapter {
  constructor({
    strategyConfigRepository = new LineItemPriceStrategyConfigRepository(),
    strategyFactory = new LineItemPriceStrategyFactory({
      businessPartnerStrategy: lineItemPriceWebhookService,
      dealPriceListStrategy: dealPriceListLineItemPriceWebhookService,
      logger,
    }),
    // Optional: when absent the adapter behaves exactly as before.
    selectedWarehouseStockService = null,
  } = {}) {
    this.strategyConfigRepository = strategyConfigRepository;
    this.strategyFactory = strategyFactory;
    this.selectedWarehouseStockService = selectedWarehouseStockService;
  }

  async preparePayload(payload, context) {
    const strategyConfig = await this.strategyConfigRepository.getLineItemPriceStrategyConfig({
      tenantModels: context?.tenantModels,
    });
    const strategy = this.strategyFactory.getStrategy(strategyConfig.strategy);

    const strategyResult = await strategy.preparePayload(payload, { ...context, strategyConfig });

    // Only events the strategy discards as unsupported may reach the selected-warehouse flow,
    // so no event handled today changes path or result.
    if (
      this.selectedWarehouseStockService
      && strategyResult?.skip === true
      && strategyResult?.meta?.reason === 'unsupported_event'
    ) {
      const handled = await this.selectedWarehouseStockService.preparePayload(payload, context);

      return handled ?? strategyResult;
    }

    return strategyResult;
  }

  markAsSent(LineItemPriceWebhookEvent, executionId, audit = null) {
    return lineItemPriceWebhookService.markAsSent(LineItemPriceWebhookEvent, executionId, audit);
  }

  markAsError(LineItemPriceWebhookEvent, executionId, error, audit = null) {
    return lineItemPriceWebhookService.markAsError(
      LineItemPriceWebhookEvent,
      executionId,
      error,
      audit
    );
  }
}

export const lineItemPriceWebhookPayloadAdapter = new LineItemPriceWebhookPayloadAdapter();

export default lineItemPriceWebhookPayloadAdapter;
