import { SAP_FLAVORS } from '#domain/sap/sap-flavor.constants.js';
import { buildSelectedWarehouseStockIndex } from '#domain/warehouses/selected-warehouse-stock.service.js';
import { createSapTransport } from '../transport/sapTransportFactory.js';
import S4StockResolver from './S4StockResolver.js';

function uniqueStrings(values) {
  return [...new Set(
    (Array.isArray(values) ? values : [])
      .map((value) => String(value ?? '').trim())
      .filter(Boolean)
  )];
}

// Stock of specific storage locations for a set of materials, for the "selected warehouse" line
// item feature. One S/4 fetch call per invocation, with one target per plant (never one call per
// line), reusing S4StockResolver. Returns Map<stockKey, quantity> keyed with
// buildSelectedWarehouseStockKey({ material, plant, storageLocation }); a combination with no
// stock rows is simply absent (the caller writes 0).
//
// Makes no S/4 call when there is nothing to look up. Errors propagate: the caller decides how to
// degrade.
export class S4SelectedWarehouseStockAdapter {
  constructor({ resolverFactory = null } = {}) {
    // Overridable for tests; by default builds an S/4 stock resolver over a transport created
    // from the tenant's own SAP config (credentials and sap-client params).
    this.resolverFactory = resolverFactory
      || ((config) => new S4StockResolver({
        transport: createSapTransport({ sapFlavor: SAP_FLAVORS.S4, config }),
      }));
  }

  async resolveStock({
    sapConfig, plants, storageLocations, itemCodes,
  }) {
    const plantList = uniqueStrings(plants).map((plant) => plant.toUpperCase());
    const locations = uniqueStrings(storageLocations);
    const materials = uniqueStrings(itemCodes);

    if (plantList.length === 0 || locations.length === 0 || materials.length === 0) {
      return new Map();
    }

    const targets = plantList.map((plant) => ({
      plant,
      storageLocations: locations,
      materials,
    }));
    const rows = await this.resolverFactory(sapConfig).fetchStockRows(targets);

    return buildSelectedWarehouseStockIndex(rows);
  }
}

export default S4SelectedWarehouseStockAdapter;
