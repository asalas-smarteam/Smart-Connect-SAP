export function normalizeMode(mode) {
  const value = String(mode || 'INCREMENTAL').trim().toUpperCase();
  return value === 'FULL' ? 'FULL' : 'INCREMENTAL';
}

export function hasDynamicFilters(config) {
  if (!Array.isArray(config?.filters)) {
    return false;
  }

  return config.filters.some((filter) => filter?.isDynamic === true);
}

const MAX_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

function hasDynamicPair(config) {
  if (!Array.isArray(config?.filters)) {
    return false;
  }

  const dynamicTypes = new Set(
    config.filters
      .filter((filter) => filter?.isDynamic === true)
      .map((filter) => String(filter?.dynamicType || '').trim())
  );

  return dynamicTypes.has('date') && dynamicTypes.has('time');
}

// Minimum overlap behind the last successful run. A document can be read before the order link
// that resolves its deal exists and is then skipped; the overlap gives it more retries.
const MIN_OVERLAP_MS = 30 * 60 * 1000;

// Lower bound for document tasks (date + time dynamic filters): the last successful run minus
// an overlap (the larger of one interval and 30 minutes), so documents updated while the task
// was not running are caught up.
// Never later than now - interval (the old rolling window) and never older than the max lookback.
function resolveDynamicSince(config, now, intervalMinutes) {
  if (!hasDynamicPair(config) || !config?.lastRun) {
    return null;
  }

  const lastRun = new Date(config.lastRun);
  if (Number.isNaN(lastRun.getTime()) || lastRun.getTime() > now.getTime()) {
    return null;
  }

  const intervalMs = intervalMinutes * 60000;
  const lowest = now.getTime() - MAX_LOOKBACK_MS;
  const highest = now.getTime() - intervalMs;
  const overlapMs = Math.max(intervalMs, MIN_OVERLAP_MS);
  const since = Math.min(Math.max(lastRun.getTime() - overlapMs, lowest), highest);

  return new Date(since);
}

export function buildSapFetchOptions(config, dateProvider = () => new Date()) {
  const mode = normalizeMode(config?.mode);
  const now = dateProvider();

  if (mode === 'FULL') {
    return {
      mode,
      now,
      skipDynamicFilters: true,
      controlledFilter: null,
      dynamicIntervalMinutes: null,
    };
  }

  const intervalMinutes = Number(config?.intervalMinutes);
  const hasDynamic = hasDynamicFilters(config);
  const hasValidInterval = Number.isFinite(intervalMinutes) && intervalMinutes > 0;
  const controlledFilter = hasDynamic
    ? null
    : (hasValidInterval
      ? `UpdateDate ge ${new Date(now.getTime() - intervalMinutes * 60000).toISOString().split('.')[0]}`
      : null);

  const options = {
    mode,
    now,
    skipDynamicFilters: false,
    dynamicIntervalMinutes: hasValidInterval ? intervalMinutes : null,
    controlledFilter,
  };

  const dynamicSince = hasValidInterval ? resolveDynamicSince(config, now, intervalMinutes) : null;
  if (dynamicSince) {
    options.dynamicSince = dynamicSince;
  }

  return options;
}

