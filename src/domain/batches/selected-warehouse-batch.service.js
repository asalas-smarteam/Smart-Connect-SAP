// "Selected warehouse" batch expiry (S/4): for the storage location the advisor picked on a line
// item, find the batches of the line's material that have stock THERE, with their expiry dates.
// Expiry logic is not reimplemented: it reuses buildBatchIndex / classifyBatch / sortBatches of the
// product-level batch expiry feature, only with the scope narrowed to (plants x storage location).
import { SELECTED_WAREHOUSE_BATCH_DEFAULT_PROPERTIES } from './batch-expiry.constants.js';
import { buildBatchIndex, normalizeBatchExpiryConfig } from './sources/s4-batch-master.strategy.js';

const PROPERTY_ROLES = Object.freeze(['nextBatch', 'nextExpiryDate', 'daysToExpiry', 'batchDetail']);

function normalizeProperties(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const properties = {};

  for (const role of PROPERTY_ROLES) {
    const name = typeof source[role] === 'string' ? source[role].trim() : '';
    properties[role] = name || SELECTED_WAREHOUSE_BATCH_DEFAULT_PROPERTIES[role];
  }

  return properties;
}

// Raw `batchExpiry` block -> normalized config, or null when off. Opt-in: only the boolean true
// activates it. stockTypes / horizonDays / includeExpired follow the product-level defaults.
export function normalizeSelectedWarehouseBatchConfig(rawValue) {
  if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue) || rawValue.isActive !== true) {
    return null;
  }

  const { stockTypes, horizonDays, includeExpired } = normalizeBatchExpiryConfig(rawValue);

  return {
    isActive: true,
    stockTypes,
    horizonDays,
    includeExpired,
    properties: normalizeProperties(rawValue.properties),
  };
}

export function listSelectedWarehouseBatchPropertyNames(config) {
  return PROPERTY_ROLES.map((role) => config.properties[role]);
}

// stockRows: A_MatlStkInAcctMod rows (with Batch); batchRows: API_BATCH_SRV/Batch rows.
// Returns (material, storageLocation) -> classified batches (ascending expiry) with stock in that
// storage location of any of `plants`. One in-memory index per distinct storage location, built
// lazily; the batch master join is Material+Batch (plant is not part of it).
export function createSelectedWarehouseBatchLookup({
  stockRows, batchRows, plants, config, now,
}) {
  const plantList = [...new Set(
    (Array.isArray(plants) ? plants : []).map((plant) => String(plant ?? '').trim().toUpperCase()).filter(Boolean)
  )];
  const indexByLocation = new Map();

  return (material, storageLocation) => {
    const location = String(storageLocation ?? '').trim();

    if (!indexByLocation.has(location)) {
      indexByLocation.set(location, buildBatchIndex(
        { stockRows, batchRows },
        {
          config: {
            warehouses: plantList.map((plant) => ({ plant, storageLocation: location })),
            stockTypes: config.stockTypes,
            horizonDays: config.horizonDays,
            includeExpired: config.includeExpired,
          },
          now,
        }
      ));
    }

    return indexByLocation.get(location).get(String(material ?? '').trim()) ?? [];
  };
}
