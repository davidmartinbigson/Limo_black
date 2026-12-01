import { NextResponse } from 'next/server';
import { randomBytes, randomUUID } from 'crypto';
import { listManagedVehicles, createPaymentAttempt, consumeLoginAttempt } from '@/lib/serverDb';
import { paymentUser } from '@/lib/paymentRequest';
import { calculateFare } from '@/lib/fare';
import { getRoadDistance, RouteVerificationError } from '@/lib/roadDistance';

export async function POST(req: Request) {
  // Explicit opt-in prevents incomplete configuration from collecting live payments.
  if (process.env.PAYMENTS_ENABLED !== 'true') return NextResponse.json({ error: 'Online payment is not available yet.' }, { status: 503 });
  let stage: 'authorization' | 'rateLimit' | 'vehicle' | 'routing' | 'fare' | 'save' = 'authorization';
  try {
    const user = await paymentUser();
    if (!user) return NextResponse.json({ error: 'Sign in required.' }, { status: 403 });
    stage = 'rateLimit';
    if (!await consumeLoginAttempt(`payment-quote:${user.id}`)) return NextResponse.json({ error: 'Too many quote requests. Please try again later.' }, { status: 429 });
    const b = await req.json();
    const str = (x: unknown, max: number) => typeof x === 'string' && x.trim().length > 0 && x.length <= max;
    if (!str(b.vehicleId, 80) || !['oneway', 'hourly'].includes(b.rideType) || !str(b.pickup, 500) || (b.rideType === 'oneway' && !str(b.dropoff, 500)) || !/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(b.time || '') || !Number.isInteger(b.passengersCount) || b.passengersCount < 1 || b.passengersCount > 14 || !Number.isInteger(b.luggageCount) || b.luggageCount < 0 || b.luggageCount > 30 || (b.rideType === 'hourly' && (!Number.isInteger(b.durationHours) || b.durationHours < 1 || b.durationHours > 24)) || !str(b.firstName, 100) || !str(b.lastName, 100) || !str(b.phone, 50) || b.roundTrip || (Array.isArray(b.extraStops) && b.extraStops.some((x: unknown) => typeof x === 'string' && x.trim()))) return NextResponse.json({ error: 'Please enter valid trip details; round trips and stops require a separate request.' }, { status: 400 });
    if (b.rideType === 'oneway' && b.pickup.trim().replace(/\s+/g, ' ').toLowerCase() === b.dropoff.trim().replace(/\s+/g, ' ').toLowerCase()) {
      return NextResponse.json({ error: 'Pickup and destination must be different for a one-way ride. For a booking from one location, choose By the hour.' }, { status: 400 });
    }
    stage = 'vehicle';
    const vehicle = (await listManagedVehicles()).find(v => v.id === b.vehicleId && v.active);
    if (!vehicle || b.passengersCount > vehicle.passengers || b.luggageCount > vehicle.luggage) return NextResponse.json({ error: 'Vehicle is unavailable or does not have enough capacity.' }, { status: 409 });
    stage = 'routing';
    const route = b.rideType === 'oneway' ? await getRoadDistance(b.pickup, b.dropoff) : null;
    const distanceMetres = route?.distanceMetres || 0;
    stage = 'fare';
    const fare = calculateFare({ baseCents: Math.round(vehicle.baseCad * 100), perKmCents: Math.round(vehicle.perKmCad * 100), hourlyCents: Math.round(vehicle.hourlyCad * 100), includedKm: vehicle.includedKm, minHours: vehicle.minHours, taxBasisPoints: Math.round(vehicle.taxPercent * 100) }, b.rideType === 'hourly' ? { type: 'hourly', hours: b.durationHours } : { type: 'oneway', distanceMetres });
    const id = randomUUID(), reference = `LB-${randomBytes(8).toString('hex').toUpperCase()}`;
    const booking = { reference, ownerEmail: user.email, createdAt: new Date().toISOString(), status: 'Confirmed', selectedClassId: vehicle.id, vehicleName: vehicle.name, vehicleModel: vehicle.model, rideType: b.rideType, pickup: route?.pickupLabel || b.pickup.trim(), dropoff: route?.dropoffLabel || '', date: b.date, time: b.time, passengersCount: b.passengersCount, luggageCount: b.luggageCount, durationHours: b.rideType === 'hourly' ? Math.max(vehicle.minHours, b.durationHours) : 0, firstName: b.firstName.trim(), lastName: b.lastName.trim(), phone: b.phone.trim(), email: user.email, totalUsd: fare.totalCents / 100, subtotalBeforeTaxCad: fare.subtotalCents / 100, hstTaxCad: fare.taxCents / 100, distanceKm: distanceMetres / 1000, durationMin: 0, extraStops: [], cabin: { temperature: '21°C Balanced', conversation: 'Discreet Silence', refreshment: 'Still Artisan Water', childSeat: 'None', notes: '' }, chauffeur: { name: '', phone: '', rating: '', languages: '', vehicleModel: '', plate: '' } };
    stage = 'save';
    await createPaymentAttempt({ id, reference, userEmail: user.email, amountCents: fare.totalCents, booking });
    return NextResponse.json({ quoteId: id, reference, amountCents: fare.totalCents, taxCents: fare.taxCents, distanceMetres, pickupLabel: route?.pickupLabel || b.pickup.trim(), dropoffLabel: route?.dropoffLabel || '', expiresInSeconds: 1800 }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    // Return only a safe diagnostic stage, never provider responses, addresses or secrets.
    const messages = {
      authorization: 'Unable to verify your session. Please try again.',
      rateLimit: 'Quote service could not check request limits. Please try again.',
      vehicle: 'Vehicle information is temporarily unavailable. Please try again.',
      routing: 'Unable to verify the road route. Check both addresses or try an hourly booking.',
      fare: 'Vehicle rates cannot be used to calculate this quote. Please check the rates in the admin panel.',
      save: 'The quote could not be saved. Please try again.',
    };
    const reason = stage === 'routing' && error instanceof RouteVerificationError ? error.reason : null;
    console.error(`Payment quote failed at ${stage}${reason ? ` (${reason})` : ''}`);
    return NextResponse.json({ error: reason ? `${messages[stage]} (${reason})` : messages[stage] }, { status: 503 });
  }
}
