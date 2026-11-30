/** Server-side fare calculation. All money is expressed in integer CAD cents.
 * Published vehicle rates are tax-inclusive; tax is extracted, not added again.
 * Distance must be independently verified by the caller; never trust browser input
 * when using this function to collect payment.
 */
export interface FareRates {
  baseCents: number;
  perKmCents: number;
  hourlyCents: number;
  includedKm: number;
  minHours: number;
  taxBasisPoints: number;
}
export type FareTrip = { type: 'oneway'; distanceMetres: number } | { type: 'hourly'; hours: number };
export interface FareResult { totalCents: number; taxCents: number; subtotalCents: number }

export function calculateFare(rates: FareRates, trip: FareTrip): FareResult {
  const { baseCents, perKmCents, hourlyCents, includedKm, minHours, taxBasisPoints } = rates;
  const integer = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;
  if (!integer(baseCents, 0, 10000000) || !integer(perKmCents, 0, 10000000) || !integer(hourlyCents, 0, 10000000) || !integer(includedKm, 0, 10000) || !integer(minHours, 1, 24) || !integer(taxBasisPoints, 0, 10000)) throw new Error('Invalid fare rates');
  let totalCents: number;
  if (trip.type === 'hourly') {
    if (!integer(trip.hours, 1, 24)) throw new Error('Invalid hourly duration');
    totalCents = hourlyCents * Math.max(minHours, trip.hours);
  } else {
    if (!integer(trip.distanceMetres, 0, 10000000)) throw new Error('Invalid distance');
    // Round the extra distance charge to the nearest cent, not the kilometres.
    const extraMetres = Math.max(0, trip.distanceMetres - includedKm * 1000);
    totalCents = baseCents + Math.round(extraMetres * perKmCents / 1000);
  }
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0 || totalCents > 10000000) throw new Error('Fare outside supported range');
  const subtotalCents = Math.round(totalCents * 10000 / (10000 + taxBasisPoints));
  return { totalCents, subtotalCents, taxCents: totalCents - subtotalCents };
}
