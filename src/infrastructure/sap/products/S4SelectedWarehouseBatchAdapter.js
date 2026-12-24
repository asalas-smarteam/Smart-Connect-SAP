import { SAP_FLAVORS } from '#domain/sap/sap-flavor.constants.js';
import { createSapTransport } from '../transport/sapTransportFactory.js';
import S4StockResolver, { MATERIALS_PER_REQUEST } from './S4StockResolver.js';
import { BATCH_MASTER_PATH, BATCH_MASTER_SELECT } from './S4BatchResolver.js';

function uniqueStrings(values) {
  return [...new Set(
    (Array.isArray(values) ? values : [])
      .map((value) => String(value ?? '').trim())
      .filter(Boolean)
  )];
}

function chunk(list, size) {
  const chunks = [];
  for (let i = 0; i < list.length; i += size) {
    chunks.push(list.slice(i, i + size));
  }
  return chunks;
}

const escapeLiteral = (value) => String(value).replace(/'/g, "''");

// Raw S/4 rows for the "selected warehouse" batch expiry of line items: the stock rows (which carry
// the `Batch`) of the selected storage locations, plus the batch master rows (expiry dates) of the
// materials that really have batch stock there. At most one stock read (one target per plant) and
// the batch master read in chunks of materials -- never one call per line. The Material+Batch join
// and all the expiry logic live in the domain. Makes no S/4 call when there is nothing to look up;
// errors propagate so the caller decides how to degrade.
export class S4SelectedWarehouseBatchAdapter {
  constructor({ transportFactory = null } = {}) {
    // Overridable for tests; by default a S/4 transport over the tenant's own SAP config.
    this.transportFactory = transportFactory
      || ((config) => createSapTransport({ sapFlavor: SAP_FLAVORS.S4, config }));
  }

  // `allLocations: true` (auto stock mode): an empty `storageLocations` means "every storage
  // location of the plants" instead of "nothing to look up".
  async resolveBatchRows({
    sapConfig, plants, storageLocations, itemCodes, allLocations = false,
  }) {
    const plantList = uniqueStrings(plants).map((plant) => plant.toUpperCase());
    const locations = uniqueStrings(storageLocations);
    const materials = uniqueStrings(itemCodes);

    if (plantList.length === 0 || (locations.length === 0 && !allLocations) || materials.length === 0) {
      return { stockRows: [], batchRows: [] };
    }

    const transport = this.transportFactory(sapConfig);
    const stockRows = await new S4StockResolver({ transport }).fetchStockRows(
      plantList.map((plant) => ({
        plant, storageLocations: locations.length > 0 ? locations : null, materials,
      }))
    );
    const batchMaterials = uniqueStrings(
      stockRows.filter((row) => String(row?.Batch ?? '').trim()).map((row) => row?.Material)
    );

    if (batchMaterials.length === 0) {
      return { stockRows, batchRows: [] };
    }

    const batchRows = (await Promise.all(chunk(batchMaterials, MATERIALS_PER_REQUEST).map((group) => {
      const members = group.map((code) => `Material eq '${escapeLiteral(code)}'`);

      return transport.fetchAll({
        path: BATCH_MASTER_PATH,
        query: {
          $select: BATCH_MASTER_SELECT,
          $filter: encodeURIComponent(members.length === 1 ? members[0] : `(${members.join(' or ')})`),
        },
      });
    }))).flat().filter(Boolean);

    return { stockRows, batchRows };
  }
}

export default S4SelectedWarehouseBatchAdapter;
