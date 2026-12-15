// Per-tenant Configuration document ({ key: 'selectedWarehouseStock', value: {
// isActive, selectedWarehouseProperty, stockProperty } }) that turns on writing the raw
// InStock of the warehouse chosen on a line item into one line-item property.
export const B1_SELECTED_WAREHOUSE_STOCK_CONFIG_KEY = 'selectedWarehouseStock';

export const B1_SELECTED_WAREHOUSE_STOCK_WARNING_CODES = Object.freeze({
  FAILED: 'selected_warehouse_stock_failed',
  NOT_IN_ITEM: 'selected_warehouse_not_in_item',
});

// HubSpot internal property names: lowercase, digits and underscores, starting with a
// letter. Deliberately rejects uppercase placeholders such as REPLACE_ME so a config
// that was never filled in stays off instead of writing to a misspelled property.
export const B1_SELECTED_WAREHOUSE_PROPERTY_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;
