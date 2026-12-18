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

function companyScalarsOf(layer) {
  const scalars = {};

  for (const [field, value] of Object.entries(layer?.CustomerCompany ?? {})) {
    if (field !== 'CompanyCode' && typeof value === 'string' && toNonEmptyString(value)) {
      scalars[field] = value;
    }
  }

  return scalars;
}

// Scalar company values (e.g. ReconciliationAccount) the creation config sets for this deal:
// sales-organization overlay under the distribution channel overlay (the channel wins). The
// CompanyCode is excluded (resolveS4CompanyCode owns it) and `defaults` are not read: an extension
// only overrides what an overlay says explicitly. Never throws.
export function resolveS4CompanyOverlayFields(creationConfig, salesArea) {
  const orgOverlay = lookupOverlay(creationConfig?.bySalesOrganization, salesArea?.salesOrganization);
  const channelOverlay = lookupOverlay(creationConfig?.byDistributionChannel, salesArea?.distributionChannel);

  return { ...companyScalarsOf(orgOverlay), ...companyScalarsOf(channelOverlay) };
}

export default { resolveS4CompanyCode, resolveS4CompanyOverlayFields };
