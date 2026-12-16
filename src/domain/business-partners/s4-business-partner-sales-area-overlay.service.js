import { toNonEmptyString } from '#shared/utils/string.utils.js';

function lookupOverlay(table, key) {
  return table && typeof table === 'object' && Object.hasOwn(table, key) ? table[key] : null;
}

function scalarsOf(layer) {
  const scalars = {};

  for (const [field, value] of Object.entries(layer?.CustomerSalesArea ?? {})) {
    if (typeof value === 'string' && toNonEmptyString(value)) {
      scalars[field] = value;
    }
  }

  return scalars;
}

// Scalar sales-area values the creation config would put on a NEW customer for this deal, with the
// same layering as buildS4BusinessPartnerCreatePayload: sales-organization overlay under the
// distribution channel overlay (the channel wins). Only non-empty strings are returned; nested
// values such as `to_SalesAreaTax` cannot be sent in a flat A_CustomerSalesArea POST. Never
// throws: a missing row just means that layer has nothing to say.
export function resolveS4SalesAreaOverlayFields(creationConfig, salesArea) {
  const orgOverlay = lookupOverlay(creationConfig?.bySalesOrganization, salesArea?.salesOrganization);
  const channelOverlay = lookupOverlay(creationConfig?.byDistributionChannel, salesArea?.distributionChannel);

  return { ...scalarsOf(orgOverlay), ...scalarsOf(channelOverlay) };
}

export default { resolveS4SalesAreaOverlayFields };
