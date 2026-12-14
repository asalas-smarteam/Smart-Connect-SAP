// Value of the "selected warehouse" line item property. Two shapes:
//   'PLANT-LOCATION'  plant and storage location joined by the FIRST hyphen (location codes never
//                     contain a hyphen, plant codes are alphanumeric), e.g. 'PLNT-0108'.
//   'LOCATION'        legacy bare storage location; the plant then comes from the sales organization.
// Returns { plant, location } (plant uppercased, null for the legacy shape) or null when the value is
// empty or malformed ('-0108', 'PLNT-'). Never throws.
export function parseSelectedWarehouseValue(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const raw = value.trim();

  if (!raw) {
    return null;
  }

  const separator = raw.indexOf('-');

  if (separator === -1) {
    return { plant: null, location: raw };
  }

  const plant = raw.slice(0, separator).trim().toUpperCase();
  const location = raw.slice(separator + 1).trim();

  return plant && location ? { plant, location } : null;
}

export default parseSelectedWarehouseValue;
