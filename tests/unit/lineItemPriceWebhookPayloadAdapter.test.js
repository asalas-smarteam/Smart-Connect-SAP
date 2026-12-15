import { jest } from '@jest/globals';
import { LineItemPriceWebhookPayloadAdapter } from '../../src/infrastructure/webhook/LineItemPriceWebhookPayloadAdapter.js';

describe('LineItemPriceWebhookPayloadAdapter strategy dispatch', () => {
  function buildAdapter(strategyConfig) {
    const businessPartnerStrategy = {
      preparePayload: jest.fn().mockResolvedValue({ handledBy: 'businessPartner' }),
    };
    const dealPriceListStrategy = {
      preparePayload: jest.fn().mockResolvedValue({ handledBy: 'dealPriceList' }),
    };
    const adapter = new LineItemPriceWebhookPayloadAdapter({
      strategyConfigRepository: {
        getLineItemPriceStrategyConfig: jest.fn().mockResolvedValue(strategyConfig),
      },
      strategyFactory: {
        getStrategy: jest.fn().mockImplementation((name) => {
          if (name === 'businessPartner_LineItemPrice') return businessPartnerStrategy;
          if (name === 'dealPriceList_LineItemPrice') return dealPriceListStrategy;
          throw new Error(`unexpected strategy ${name}`);
        }),
      },
    });

    return { adapter, businessPartnerStrategy, dealPriceListStrategy };
  }

  it('routes to the legacy strategy by default', async () => {
    const { adapter, businessPartnerStrategy, dealPriceListStrategy } = buildAdapter({
      strategy: 'businessPartner_LineItemPrice',
    });
    const context = { tenantModels: {}, tenant: {}, tenantKey: 'tenant_1' };

    const result = await adapter.preparePayload({ some: 'payload' }, context);

    expect(result).toEqual({ handledBy: 'businessPartner' });
    expect(businessPartnerStrategy.preparePayload).toHaveBeenCalledWith(
      { some: 'payload' },
      expect.objectContaining({
        ...context,
        strategyConfig: { strategy: 'businessPartner_LineItemPrice' },
      })
    );
    expect(dealPriceListStrategy.preparePayload).not.toHaveBeenCalled();
  });

  it('routes to the dealPriceList strategy when configured', async () => {
    const strategyConfig = {
      strategy: 'dealPriceList_LineItemPrice',
      dealPriceListProperty: 'lista_de_precios',
    };
    const { adapter, businessPartnerStrategy, dealPriceListStrategy } = buildAdapter(strategyConfig);

    const result = await adapter.preparePayload({ some: 'payload' }, { tenantModels: {} });

    expect(result).toEqual({ handledBy: 'dealPriceList' });
    expect(dealPriceListStrategy.preparePayload).toHaveBeenCalledWith(
      { some: 'payload' },
      expect.objectContaining({ strategyConfig })
    );
    expect(businessPartnerStrategy.preparePayload).not.toHaveBeenCalled();
  });
});

describe('LineItemPriceWebhookPayloadAdapter selected warehouse stock fall-through', () => {
  const UNSUPPORTED = { skip: true, meta: { reason: 'unsupported_event' } };

  function buildAdapter({ strategyResult, handled = null } = {}) {
    const strategy = { preparePayload: jest.fn().mockResolvedValue(strategyResult) };
    const selectedWarehouseStockService = {
      preparePayload: jest.fn().mockResolvedValue(handled),
    };
    const adapter = new LineItemPriceWebhookPayloadAdapter({
      strategyConfigRepository: {
        getLineItemPriceStrategyConfig: jest.fn().mockResolvedValue({ strategy: 'x' }),
      },
      strategyFactory: { getStrategy: jest.fn().mockReturnValue(strategy) },
      selectedWarehouseStockService,
    });

    return { adapter, selectedWarehouseStockService };
  }

  it('consults the service only after an unsupported_event skip and returns its result', async () => {
    const handled = { skip: true, executionId: 'e1', meta: { handled: true } };
    const { adapter, selectedWarehouseStockService } = buildAdapter({
      strategyResult: UNSUPPORTED,
      handled,
    });
    const payload = { propertyName: 'bodega_seleccionada' };
    const context = { tenantModels: {}, tenantKey: 't' };

    const result = await adapter.preparePayload(payload, context);

    expect(result).toBe(handled);
    expect(selectedWarehouseStockService.preparePayload).toHaveBeenCalledWith(payload, context);
  });

  it('hands a line_item.creation event (discarded by the price strategy) to the stock service', async () => {
    const handled = { skip: true, executionId: 'e2', meta: { handled: true } };
    const { adapter, selectedWarehouseStockService } = buildAdapter({
      strategyResult: UNSUPPORTED,
      handled,
    });
    const payload = { subscriptionType: 'line_item.creation', objectId: 555 };
    const context = { tenantModels: {}, tenantKey: 't' };

    const result = await adapter.preparePayload(payload, context);

    expect(result).toBe(handled);
    expect(selectedWarehouseStockService.preparePayload).toHaveBeenCalledWith(payload, context);
  });

  it('returns the original unsupported_event result untouched when the service does not handle it', async () => {
    const { adapter } = buildAdapter({ strategyResult: UNSUPPORTED, handled: null });

    const result = await adapter.preparePayload({}, { tenantModels: {} });

    expect(result).toBe(UNSUPPORTED);
  });

  it.each([
    ['a handled result', { skip: true, meta: { reason: 'deal_line_items_price_list_recalculated' } }],
    ['another skip reason', { skip: true, meta: { reason: 'duplicate_event' } }],
    ['a non-skip result', { skip: false, payload: {} }],
  ])('does not consult the service for %s', async (_label, strategyResult) => {
    const { adapter, selectedWarehouseStockService } = buildAdapter({ strategyResult });

    const result = await adapter.preparePayload({}, { tenantModels: {} });

    expect(result).toBe(strategyResult);
    expect(selectedWarehouseStockService.preparePayload).not.toHaveBeenCalled();
  });

  it('propagates an error thrown by the service so the controller answers an error', async () => {
    const { adapter, selectedWarehouseStockService } = buildAdapter({ strategyResult: UNSUPPORTED });
    selectedWarehouseStockService.preparePayload.mockRejectedValue(new Error('SAP exploded'));

    await expect(adapter.preparePayload({}, { tenantModels: {} })).rejects.toThrow('SAP exploded');
  });

  it('keeps today\'s behavior when no service is provided', async () => {
    const strategy = { preparePayload: jest.fn().mockResolvedValue(UNSUPPORTED) };
    const adapter = new LineItemPriceWebhookPayloadAdapter({
      strategyConfigRepository: {
        getLineItemPriceStrategyConfig: jest.fn().mockResolvedValue({ strategy: 'x' }),
      },
      strategyFactory: { getStrategy: jest.fn().mockReturnValue(strategy) },
    });

    expect(await adapter.preparePayload({}, { tenantModels: {} })).toBe(UNSUPPORTED);
  });
});
