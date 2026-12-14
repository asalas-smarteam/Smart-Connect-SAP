import ProductPropertiesProjection from './product-properties.projection.js';

const productProjection = new ProductPropertiesProjection();

// Batches of the selected warehouse -> the four line item properties, under the configured names.
// Reuses the product-level projection so the values and the detail format stay identical: "next"
// always looks forward (expired batches never win), '' (never 0) when nothing applies so HubSpot
// clears a stale value.
export function projectSelectedWarehouseBatchProperties({ batches, config }) {
  const projected = productProjection.project({ batches, config });
  const { properties } = config;

  return {
    [properties.nextBatch]: projected.lote_proximo_vencer,
    [properties.nextExpiryDate]: projected.fecha_vencimiento_proxima,
    [properties.daysToExpiry]: projected.dias_para_vencer,
    [properties.batchDetail]: projected.lotes_detalle,
  };
}

export default projectSelectedWarehouseBatchProperties;
