import 'server-only';

export interface VerifiedRoute { distanceMetres: number; pickupLabel: string; dropoffLabel: string }
export class RouteVerificationError extends Error {
  constructor(public readonly reason: 'configuration' | 'geocoding-service' | 'address-match' | 'directions-service' | 'distance') {
    super('Route verification failed');
  }
}
/** Server-side geocoding and routing. Never use browser-provided coordinates for charging. */
export async function getRoadDistance(pickup: string, dropoff: string): Promise<VerifiedRoute> {
  const key = process.env.OPENROUTESERVICE_API_KEY;
  if (!key) throw new RouteVerificationError('configuration');
  if (!pickup.trim() || !dropoff.trim() || pickup.length > 500 || dropoff.length > 500) throw new Error('Invalid route');
  async function geocode(address: string): Promise<{ coordinates: [number, number]; label: string }> {
    const params = new URLSearchParams({ text: address.trim(), 'boundary.country': 'CA', size: '1' });
    const response = await fetch(`https://api.openrouteservice.org/geocode/search?${params}`, { headers: { Authorization: key! }, cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new RouteVerificationError('geocoding-service');
    const data = await response.json();
    const item = data.features?.[0];
    const coords = item?.geometry?.coordinates;
    const properties = item?.properties;
    if (!Array.isArray(coords) || coords.length < 2 || !Number.isFinite(coords[0]) || !Number.isFinite(coords[1]) || coords[0] < -141 || coords[0] > -52 || coords[1] < 41 || coords[1] > 84 || properties?.country_a !== 'CAN' || typeof properties.label !== 'string' || !properties.label || typeof properties.confidence !== 'number' || properties.confidence < 0.8) throw new RouteVerificationError('address-match');
    return { coordinates: [coords[0], coords[1]], label: properties.label.slice(0, 500) };
  }
  const [start, end] = await Promise.all([geocode(pickup), geocode(dropoff)]);
  const response = await fetch('https://api.openrouteservice.org/v2/directions/driving-car/json', { method: 'POST', headers: { Authorization: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ coordinates: [start.coordinates, end.coordinates] }), cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new RouteVerificationError('directions-service');
  const data = await response.json();
  const metres = data.routes?.[0]?.summary?.distance;
  if (typeof metres !== 'number' || !Number.isFinite(metres) || metres <= 0 || metres > 10000000) throw new RouteVerificationError('distance');
  return { distanceMetres: Math.round(metres), pickupLabel: start.label, dropoffLabel: end.label };
}
