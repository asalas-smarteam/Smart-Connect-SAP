// Per-tenant Configuration document ({ key: 'selectedWarehouseStock', value: {
// isActive, selectedWarehouseProperty, stockProperty } }) that turns on writing the raw
// InStock of the warehouse chosen on a line item into one line-item property.
export const B1_SELECTED_WAREHOUSE_STOCK_CONFIG_KEY = 'selectedWarehouseStock';

export const B1_SELECTED_WAREHOUSE_STOCK_WARNING_CODES = Object.freeze({
  FAILED: 'selected_warehouse_stock_failed',
  NOT_IN_ITEM: 'selected_warehouse_not_in_item',
});

// A line item read right after its creation can still show an empty selector, so the creation
// path re-reads before giving up. These are the outcomes recorded for that selector lookup.
export const B1_SELECTED_WAREHOUSE_SELECTION_OUTCOMES = Object.freeze({
  FOUND_ON_FIRST_READ: 'found_on_first_read',
  FOUND_ON_REREAD: 'found_on_reread',
  NO_SELECTION_AFTER_RETRIES: 'no_selection_after_retries',
});

export const B1_SELECTED_WAREHOUSE_SKIP_REASONS = Object.freeze({
  NO_SELECTION_AFTER_RETRIES: 'no_selection_after_retries',
});

// HubSpot internal property names: lowercase, digits and underscores, starting with a
// letter. Deliberately rejects uppercase placeholders such as REPLACE_ME so a config
// that was never filled in stays off instead of writing to a misspelled property.
export const B1_SELECTED_WAREHOUSE_PROPERTY_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;
