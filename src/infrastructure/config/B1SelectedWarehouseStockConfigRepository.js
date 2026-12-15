import { B1_SELECTED_WAREHOUSE_STOCK_CONFIG_KEY } from '#domain/warehouses/b1-selected-warehouse-stock.constants.js';
import { normalizeB1SelectedWarehouseStockConfig } from '#domain/warehouses/b1-selected-warehouse-stock.service.js';
import logger from '../logger/logger.js';

export class B1SelectedWarehouseStockConfigRepository {
  // Never throws and never writes: reads with findOne (no upsert-on-missing like
  // tenantConfiguration.service.js's getValue), so a tenant that never configured this
  // does not get a document created and stays off.
  async getConfig({ tenantModels, tenantContext } = {}) {
    const Configuration = tenantModels?.Configuration ?? tenantContext?.tenantModels?.Configuration;

    if (typeof Configuration?.findOne !== 'function') {
      return { isActive: false };
    }

    try {
      const query = Configuration.findOne({ key: B1_SELECTED_WAREHOUSE_STOCK_CONFIG_KEY });
      const document = typeof query?.lean === 'function' ? await query.lean() : await query;
      const raw = document?.value ?? null;
      const config = normalizeB1SelectedWarehouseStockConfig(raw);

      if (raw?.isActive === true && !config.isActive) {
        logger.warn({
          msg: 'selectedWarehouseStock config is active but invalid; treating it as off',
        });
      }

      return config;
    } catch (error) {
      logger.warn({
        msg: 'selectedWarehouseStock config read failed; treating it as off',
        error: error?.message,
      });
      return { isActive: false };
    }
  }
}

export default B1SelectedWarehouseStockConfigRepository;
