import { normalizeNumber, toNonEmptyString } from '#shared/utils/string.utils.js';

// A price is manual when the line holds a positive price that is not the last one the integration
// wrote. The last SAP price lives in a line item property, so the comparison needs no history call.
// Without that value there is nothing to compare with and SAP wins, as before. Clearing the price
// or setting it to 0 gives the line back to SAP.
export function resolveManualPrice({ currentPrice, lastSapPrice } = {}) {
  if (!toNonEmptyString(lastSapPrice)) {
    return null;
  }

  const current = normalizeNumber(currentPrice, null);
  const last = normalizeNumber(lastSapPrice, null);

  if (!Number.isFinite(current) || !Number.isFinite(last) || current <= 0 || current === last) {
    return null;
  }

  return current;
}

export default { resolveManualPrice };
