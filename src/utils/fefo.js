import { getExpirationStatus } from './dates.js';

/**
 * Filters batches for a reference with remainingQty > 0 and sorts strictly by FEFO
 * (First Expired, First Out): earliest expirationDate first, tie-broken by productionDate and receivingDate.
 */
export function sortBatchesFEFO(batches, warningThresholdDays = 30) {
  return batches
    .filter((b) => b.remainingQty > 0)
    .map((b) => ({
      ...b,
      expirationInfo: getExpirationStatus(b.expirationDate, warningThresholdDays, b.remainingQty),
    }))
    .sort((a, b) => {
      if (a.expirationDate !== b.expirationDate) {
        return a.expirationDate.localeCompare(b.expirationDate);
      }
      if (a.productionDate !== b.productionDate) {
        return a.productionDate.localeCompare(b.productionDate);
      }
      return a.receivingDate.localeCompare(b.receivingDate);
    });
}

/**
 * Returns the recommended FEFO batch (earliest-expiring non-expired active batch)
 * along with metadata about whether earlier expired batches exist.
 */
export function analyzeFEFOSelection(availableBatches, warningThresholdDays = 30) {
  const sorted = sortBatchesFEFO(availableBatches, warningThresholdDays);
  const nonExpired = sorted.filter((b) => b.expirationInfo.status !== 'EXPIRED');
  const expired = sorted.filter((b) => b.expirationInfo.status === 'EXPIRED');

  return {
    sortedBatches: sorted,
    recommendedBatch: nonExpired[0] || null,
    expiredBatches: expired,
    hasOnlyExpired: sorted.length > 0 && nonExpired.length === 0,
  };
}
