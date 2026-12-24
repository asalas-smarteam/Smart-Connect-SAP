// "Auto stock" (S/4), an opt-in mode of the `s4SelectedWarehouseStock` configuration: the advisor
// does NOT pick a storage location. For every line item of the deal the plant is the deal's
// sales organization (identity, `plantBySalesOrganization` is NOT applied) and the free-use stock
// of the plant, restricted to the allowed storage locations, is written as ONE total number plus
// a per-(warehouse, batch) detail text.
//
// Config block (`value.autoStock` of the Configuration document):
//   { isActive: true,                       // strict boolean, opt-in
//     totalProperty: 'stock_total',         // default
//     batchDetailProperty: 'lotes_detalle', // default
//     includeExpired: false,                // default: expired batches neither shown nor counted
//     batchFilterByPlant: { '<plant>': { include: ['<batch>'] } | { exclude: ['<batch>'] } } }
//
// Rules (all pure, no I/O):
//  - only rows of stock type '01' (unrestricted use), no special stock, quantity > 0;
//  - allowed storage locations come from `allowedWarehousesByPlant[plant]`; a plant without a list
//    counts every location, and a row with an empty location counts only in that case;
//  - batch filter: `include` wins, then `exclude` is applied; rows without a batch are not filtered;
//  - an expired batch (expiry before today) is hidden from the total AND the detail, unless
//    `includeExpired` is true: then it is summed and printed as `VENCIDO <date>`.
import { BATCH_STATUS, SELECTED_WAREHOUSE_BATCH_DEFAULT_PROPERTIES } from '#domain/batches/batch-expiry.constants.js';
import { classifyBatch, roundQuantity } from '#domain/batches/batch-expiry.service.js';
import { parseODataDate } from '#domain/batches/sources/s4-batch-master.strategy.js';

export const AUTO_STOCK_DEFAULT_TOTAL_PROPERTY = 'stock_total';
export const AUTO_STOCK_DEFAULT_DETAIL_PROPERTY = SELECTED_WAREHOUSE_BATCH_DEFAULT_PROPERTIES.batchDetail;

// Free use. Fixed on purpose: quality inspection, blocked and special stock never count.
const FREE_USE_STOCK_TYPE = '01';
// Classification horizon is irrelevant here (only expired / not expired matters).
const UNUSED_HORIZON_DAYS = 0;

function toTrimmedString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeBatchList(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return [...new Set(
    value
      .filter((entry) => typeof entry === 'string')
      .map((entry) => entry.trim().toUpperCase())
      .filter(Boolean)
  )];
}

function normalizeBatchFilterByPlant(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const map = {};

  for (const [plant, rule] of Object.entries(value)) {
    const key = plant.trim().toUpperCase();

    if (!key || !rule || typeof rule !== 'object' || Array.isArray(rule)) {
      continue;
    }

    const include = normalizeBatchList(rule.include);
    const exclude = normalizeBatchList(rule.exclude);

    if (include.length > 0 || exclude.length > 0) {
      map[key] = {
        ...(include.length > 0 ? { include } : {}),
        ...(exclude.length > 0 ? { exclude } : {}),
      };
    }
  }

  return map;
}

// Raw `autoStock` block -> normalized config, or null when off (anything but the boolean true).
export function normalizeAutoStockConfig(rawValue) {
  if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue) || rawValue.isActive !== true) {
    return null;
  }

  return {
    isActive: true,
    totalProperty: toTrimmedString(rawValue.totalProperty) || AUTO_STOCK_DEFAULT_TOTAL_PROPERTY,
    batchDetailProperty: toTrimmedString(rawValue.batchDetailProperty) || AUTO_STOCK_DEFAULT_DETAIL_PROPERTY,
    includeExpired: rawValue.includeExpired === true,
    batchFilterByPlant: normalizeBatchFilterByPlant(rawValue.batchFilterByPlant),
  };
}

export function listAutoStockPropertyNames(autoStock) {
  return [autoStock.totalProperty, autoStock.batchDetailProperty];
}

// 26000 -> '26,000', 12.5 -> '12.5', 1234.567 -> '1,234.567'
export function formatAutoStockQuantity(value) {
  return roundQuantity(value).toLocaleString('en-US', { maximumFractionDigits: 3 });
}

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

function isBatchAllowed(rule, batch) {
  if (!batch || !rule) {
    return true;
  }

  const key = batch.toUpperCase();

  if (rule.include?.length > 0 && !normalizeBatchList(rule.include).includes(key)) {
    return false;
  }

  return !(rule.exclude?.length > 0 && normalizeBatchList(rule.exclude).includes(key));
}

function isLocationAllowed(allowedLocations, storageLocation) {
  if (!allowedLocations) {
    return true;
  }

  return Boolean(storageLocation) && allowedLocations.includes(storageLocation);
}

function compareLines(a, b) {
  const aTime = a.expirationDate ? a.expirationDate.getTime() : Infinity;
  const bTime = b.expirationDate ? b.expirationDate.getTime() : Infinity;

  if (aTime !== bTime) {
    return aTime - bTime;
  }

  return a.warehouse.localeCompare(b.warehouse) || a.batch.localeCompare(b.batch);
}

function renderLine(plant, line) {
  const dateText = line.expirationDate ? formatDate(line.expirationDate) : null;
  let expiryText = 'sin fecha';

  if (dateText) {
    expiryText = line.status === BATCH_STATUS.VENCIDO ? `VENCIDO ${dateText}` : `vence ${dateText}`;
  }

  return `${plant} - ${line.warehouse || 'sin bodega'} - ${line.batch} - ${expiryText} - ${formatAutoStockQuantity(line.quantity)}`;
}

// stockRows: A_MatlStkInAcctMod rows (with Batch); batchRows: API_BATCH_SRV/Batch rows. Returns
// `(material) -> { total, detail }` for the deal's `plant`. `allowedWarehouses` is the plant's
// allowlist (array) or null/undefined for "every location".
export function createAutoStockLookup({
  stockRows, batchRows, plant, allowedWarehouses = null, batchFilter = null, includeExpired = false, now,
}) {
  const plantKey = toTrimmedString(plant).toUpperCase();
  const allowed = Array.isArray(allowedWarehouses) && allowedWarehouses.length > 0 ? allowedWarehouses : null;
  const expiryByKey = new Map();

  for (const row of Array.isArray(batchRows) ? batchRows : []) {
    const material = String(row?.Material ?? '').trim();
    const batch = String(row?.Batch ?? '').trim();

    if (material && batch) {
      expiryByKey.set(`${material}|${batch}`, parseODataDate(row?.ShelfLifeExpirationDate));
    }
  }

  // material -> { noBatch: number, lines: Map<`${warehouse}|${batch}`, line> }
  const byMaterial = new Map();

  for (const row of Array.isArray(stockRows) ? stockRows : []) {
    const material = String(row?.Material ?? '').trim();
    const batch = String(row?.Batch ?? '').trim();
    const storageLocation = String(row?.StorageLocation ?? '').trim();
    const quantity = Number(row?.MatlWrhsStkQtyInMatlBaseUnit ?? 0) || 0;

    if (!material || quantity <= 0
      || String(row?.Plant ?? '').trim().toUpperCase() !== plantKey
      || String(row?.InventorySpecialStockType ?? '').trim()
      || String(row?.InventoryStockType ?? '').trim() !== FREE_USE_STOCK_TYPE
      || !isLocationAllowed(allowed, storageLocation)
      || !isBatchAllowed(batchFilter, batch)) {
      continue;
    }

    if (!byMaterial.has(material)) {
      byMaterial.set(material, { noBatch: 0, lines: new Map() });
    }

    const entry = byMaterial.get(material);

    if (!batch) {
      entry.noBatch += quantity;
      continue;
    }

    const expirationDate = expiryByKey.get(`${material}|${batch}`) ?? null;
    const { status } = classifyBatch({ expirationDate, now, horizonDays: UNUSED_HORIZON_DAYS });

    if (status === BATCH_STATUS.VENCIDO && !includeExpired) {
      continue;
    }

    const lineKey = `${storageLocation}|${batch}`;

    if (!entry.lines.has(lineKey)) {
      entry.lines.set(lineKey, {
        warehouse: storageLocation, batch, expirationDate, status, quantity: 0,
      });
    }

    entry.lines.get(lineKey).quantity += quantity;
  }

  return (material) => {
    const entry = byMaterial.get(String(material ?? '').trim());

    if (!entry) {
      return { total: 0, detail: '' };
    }

    const lines = [...entry.lines.values()].sort(compareLines);
    const total = lines.reduce((sum, line) => sum + line.quantity, entry.noBatch);

    return {
      total: roundQuantity(total),
      detail: lines.map((line) => renderLine(plantKey, line)).join('\n'),
    };
  };
}
