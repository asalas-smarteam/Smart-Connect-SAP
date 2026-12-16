import { toNonEmptyString } from '#shared/utils/string.utils.js';

function companyCodeOf(layer) {
  return toNonEmptyString(layer?.CustomerCompany?.CompanyCode);
}

function lookupOverlay(table, key) {
  return table && typeof table === 'object' && Object.hasOwn(table, key) ? table[key] : null;
}

// Resolves the company code a NEW partner would be created in for this deal, with the same
// layering as buildS4BusinessPartnerCreatePayload: distribution channel overlay >
// sales-organization overlay > defaults (personDefaults for person partners). Returns null when
// no layer carries one. Unlike the creation builder this never throws: a missing organization
// row just means that layer has nothing to say.
export function resolveS4CompanyCode(creationConfig, salesArea, category = 'organization') {
  const defaults = (category === 'person' ? creationConfig?.personDefaults : null)
    ?? creationConfig?.defaults;
  const orgOverlay = lookupOverlay(creationConfig?.bySalesOrganization, salesArea?.salesOrganization);
  const channelOverlay = lookupOverlay(creationConfig?.byDistributionChannel, salesArea?.distributionChannel);

  return companyCodeOf(channelOverlay) ?? companyCodeOf(orgOverlay) ?? companyCodeOf(defaults) ?? null;
}

export default { resolveS4CompanyCode };
