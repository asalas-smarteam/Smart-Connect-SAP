import { B1_SELECTED_WAREHOUSE_PROPERTY_NAME_PATTERN } from './b1-selected-warehouse-stock.constants.js';

const OFF_CONFIG = Object.freeze({ isActive: false });

function isValidPropertyName(value) {
  return typeof value === 'string' && B1_SELECTED_WAREHOUSE_PROPERTY_NAME_PATTERN.test(value);
}

// Pure: turns the raw Configuration value into either an active config or { isActive: false }.
// Anything that is not a fully valid, strictly active config is off.
export function normalizeB1SelectedWarehouseStockConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...OFF_CONFIG };
  }

  const { isActive, selectedWarehouseProperty, stockProperty } = raw;

  if (
    isActive !== true
    || !isValidPropertyName(selectedWarehouseProperty)
    || !isValidPropertyName(stockProperty)
    || selectedWarehouseProperty === stockProperty
  ) {
    return { ...OFF_CONFIG };
  }

  return { isActive: true, selectedWarehouseProperty, stockProperty };
}

// Pure: reads the raw InStock of one warehouse from Item.ItemWarehouseInfoCollection.
// found: false means the item has no row for that warehouse (never turned into 0).
// A found row with a null/absent InStock is 0.
export function findB1WarehouseInStock(itemWarehouseInfoCollection, warehouseCode) {
  const code = String(warehouseCode ?? '').trim();

  if (!code || !Array.isArray(itemWarehouseInfoCollection)) {
    return { found: false, inStock: null };
  }

  const row = itemWarehouseInfoCollection.find(
    (entry) => entry && String(entry.WarehouseCode ?? '').trim() === code,
  );

  if (!row) {
    return { found: false, inStock: null };
  }

  const inStock = Number(row.InStock ?? 0);

  return { found: true, inStock: Number.isFinite(inStock) ? inStock : 0 };
}
