import {
  SELECTED_WAREHOUSE_STOCK_CONFIG_KEY,
  normalizeSelectedWarehouseStockConfig,
} from '#domain/warehouses/selected-warehouse-stock.service.js';
import defaultLogger from '#infrastructure/logger/logger.js';

export class SelectedWarehouseStockConfigRepository {
  constructor({ logger = defaultLogger } = {}) {
    this.logger = logger;
  }

  // Never throws: the feature is a complement of the price flow, so a config read failure just
  // means it is off for this run. Reads with findOne (no upsert-on-missing), so a tenant that has
  // not configured it does not get empty documents created. Returns the normalized config, or
  // null when the feature is off.
  async getConfig({ tenantModels } = {}) {
    const Configuration = tenantModels?.Configuration;

    if (typeof Configuration?.findOne !== 'function') {
      return null;
    }

    try {
      const query = Configuration.findOne({ key: SELECTED_WAREHOUSE_STOCK_CONFIG_KEY });
      const document = typeof query?.lean === 'function' ? await query.lean() : await query;

      return normalizeSelectedWarehouseStockConfig(document?.value);
    } catch (error) {
      this.logger.warn?.({
        msg: 'Selected warehouse stock config read failed; feature off for this run',
        error: error.message,
      });

      return null;
    }
  }
}

export default SelectedWarehouseStockConfigRepository;
