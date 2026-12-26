// "Selected warehouse stock" (S/4): the advisor picks ONE storage location on a deal line item and
// the stock of that storage location is written into ONE line item property. The plant is the
// deal's sales organization (identity by default, overridable by a configurable map).
//
// Tenant Configuration document:
//   { key: 's4SelectedWarehouseStock', value: {
//       isActive: true,                              // strict boolean, opt-in
//       selectedWarehouseProperty: '<line item property holding the storage location code>',
//       stockProperty: '<line item property that receives the stock>',
//       plantBySalesOrganization: { '<salesOrg>': '<plant>' | ['<plant>', ...] },  // optional
//       allowedWarehousesByPlant: { '<plant>': ['<storage location>', ...] },  // optional allowlist
//       batchExpiry: { isActive: true, stockTypes?, horizonDays?, includeExpired?, properties? },  // optional
//       autoStock: { isActive: true, totalProperty?, batchDetailProperty?, includeExpired?,
//                    batchFilterByPlant? }  // optional; see auto-stock.service.js. When active, the
//                                           // two selection properties above become optional
//       stockNotices: { noStock: { enabled: true }, unavailable: { enabled: true } }
//                                           // optional, only with autoStock; see stock-notice.service.js
//   } }
import { normalizeAutoStockConfig } from './auto-stock.service.js';
import { normalizeStockNoticesConfig } from './stock-notice.service.js';
import { normalizeSelectedWarehouseBatchConfig } from '#domain/batches/selected-warehouse-batch.service.js';
import { normalizeS4StockTypes, buildS4StockIndex } from './strategies/s4-plant-storage-location.strategy.js';
import { QUANTITY_DECIMALS } from './warehouse-stock-strategy.constants.js';

export const SELECTED_WAREHOUSE_STOCK_CONFIG_KEY = 's4SelectedWarehouseStock';

function toTrimmedString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizePlantList(value) {
  const entries = Array.isArray(value) ? value : [value];

  return [...new Set(
    entries
      .filter((entry) => typeof entry === 'string')
      .map((entry) => entry.trim().toUpperCase())
      .filter(Boolean)
  )];
}

function normalizePlantMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const map = {};

  for (const [salesOrganization, plants] of Object.entries(value)) {
    const key = salesOrganization.trim().toUpperCase();
    const list = normalizePlantList(plants);

    if (key && list.length > 0) {
      map[key] = list;
    }
  }

  return map;
}

// Raw `value` of the Configuration document -> normalized config, or null when the feature is off.
// Off means: no document, `isActive` anything other than the boolean true, or a missing property
// name (an active config that cannot name its two properties cannot do anything useful).
export function normalizeSelectedWarehouseStockConfig(rawValue) {
  if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
    return null;
  }

  if (rawValue.isActive !== true) {
    return null;
  }

  const selectedWarehouseProperty = toTrimmedString(rawValue.selectedWarehouseProperty);
  const stockProperty = toTrimmedString(rawValue.stockProperty);
  const autoStock = normalizeAutoStockConfig(rawValue.autoStock);

  // The two selection properties are only optional when the auto stock block is active.
  if (!autoStock && (!selectedWarehouseProperty || !stockProperty)) {
    return null;
  }

  const batchExpiry = normalizeSelectedWarehouseBatchConfig(rawValue.batchExpiry);
  const allowedWarehousesByPlant = normalizeAllowedWarehouses(rawValue.allowedWarehousesByPlant);
  // The notices describe the auto stock result, so they mean nothing without it.
  const stockNotices = autoStock ? normalizeStockNoticesConfig(rawValue.stockNotices) : null;

  return {
    isActive: true,
    selectedWarehouseProperty,
    stockProperty,
    plantBySalesOrganization: normalizePlantMap(rawValue.plantBySalesOrganization),
    // Only present when active, so a config without it keeps its previous shape.
    ...(batchExpiry ? { batchExpiry } : {}),
    ...(allowedWarehousesByPlant ? { allowedWarehousesByPlant } : {}),
    ...(autoStock ? { autoStock } : {}),
    ...(stockNotices ? { stockNotices } : {}),
  };
}

// { PLANT: ['0108', ...] } -> normalized map, or null when there is nothing to restrict. A plant
// without a valid location list is dropped (= unrestricted), never turned into "nothing allowed".
function normalizeAllowedWarehouses(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const map = {};

  for (const [plant, locations] of Object.entries(value)) {
    const key = plant.trim().toUpperCase();
    const list = Array.isArray(locations)
      ? [...new Set(locations.filter((code) => typeof code === 'string').map((code) => code.trim()).filter(Boolean))]
      : [];

    if (key && list.length > 0) {
      map[key] = list;
    }
  }

  return Object.keys(map).length > 0 ? map : null;
}

// A storage location is valid for a plant unless the plant is in the allowlist and the location is
// not listed. With several plants, every restricted one must list it.
export function isWarehouseAllowedForPlants(config, plants, location) {
  const allowlist = config?.allowedWarehousesByPlant;

  if (!allowlist) {
    return true;
  }

  return plants.every((plant) => {
    const allowed = allowlist[String(plant ?? '').trim().toUpperCase()];
    return !allowed || allowed.includes(location);
  });
}

// Sales organization -> plant(s). Identity unless the config maps it.
export function resolvePlantsForSalesOrganization(config, salesOrganization) {
  const key = toTrimmedString(salesOrganization).toUpperCase();

  if (!key) {
    return [];
  }

  return config?.plantBySalesOrganization?.[key] ?? [key];
}

// Stock key shared by the index builder and the readers: material + plant + storage location.
export function buildSelectedWarehouseStockKey({ material, plant, storageLocation }) {
  return [
    String(material ?? '').trim(),
    String(plant ?? '').trim().toUpperCase(),
    String(storageLocation ?? '').trim(),
  ].join('|');
}

function roundQuantity(value) {
  const factor = 10 ** QUANTITY_DECIMALS;
  return Math.round((Number(value) || 0) * factor) / factor;
}

// Raw A_MatlStkInAcctMod rows -> Map<buildSelectedWarehouseStockKey, number>.
// Same rules as the product-level per-warehouse stock so the numbers match: special stock
// (consignment, subcontracting) is discarded, batches are summed, and only the default stock
// type (unrestricted-use, '01') counts.
export function buildSelectedWarehouseStockIndex(rows) {
  const stockTypes = normalizeS4StockTypes(undefined);
  const stock = new Map();

  for (const [material, entries] of buildS4StockIndex(rows)) {
    for (const entry of entries) {
      if (!stockTypes.includes(entry.stockType)) {
        continue;
      }

      const key = buildSelectedWarehouseStockKey({
        material,
        plant: entry.plant,
        storageLocation: entry.storageLocation,
      });

      stock.set(key, (stock.get(key) ?? 0) + entry.quantity);
    }
  }

  for (const [key, quantity] of stock) {
    stock.set(key, roundQuantity(quantity));
  }

  return stock;
}
