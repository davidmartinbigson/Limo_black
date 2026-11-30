import { cookies, headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, verifySessionToken } from '@/lib/jwt';
import { findUserByEmail, listManagedVehicles, saveManagedVehicle, type ManagedVehicle } from '@/lib/serverDb';

async function authorize() {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  const session = token ? await verifySessionToken(token) : null;
  if (!session || session.role !== 'admin') return false;
  const user = await findUserByEmail(session.email);
  return !!user && user.id === session.id && user.role === 'admin';
}
async function sameOrigin() {
  const h = await headers();
  try { return !!h.get('origin') && new URL(h.get('origin')!).host === (h.get('x-forwarded-host') || h.get('host')); } catch { return false; }
}
export async function GET() {
  try {
    if (!await authorize()) return NextResponse.json({ error: 'Admin access required.' }, { status: 403 });
    return NextResponse.json({ vehicles: await listManagedVehicles() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return NextResponse.json({ error: 'Fleet service unavailable.' }, { status: 503 }); }
}
export async function POST(request: Request) {
  try {
    if (!await sameOrigin() || !await authorize()) return NextResponse.json({ error: 'Admin access required.' }, { status: 403 });
    const v = await request.json();
    const text = (s: unknown, max: number) => typeof s === 'string' && s.trim().length > 0 && s.trim().length <= max;
    const price = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100000 && Math.abs(n * 100 - Math.round(n * 100)) < 0.000001;
    if (typeof v.id !== 'string' || (v.id !== '' && !/^[0-9a-f-]{36}$/i.test(v.id)) || !text(v.name, 100) || !text(v.model, 120) || !['sedan', 'suv', 'van'].includes(v.category) || !Number.isInteger(v.passengers) || v.passengers < 1 || v.passengers > 14 || !Number.isInteger(v.luggage) || v.luggage < 0 || v.luggage > 30 || !price(v.baseCad) || !price(v.perKmCad) || !price(v.hourlyCad) || !Number.isInteger(v.includedKm) || v.includedKm < 0 || v.includedKm > 10000 || !Number.isInteger(v.minHours) || v.minHours < 1 || v.minHours > 24 || !price(v.taxPercent) || v.taxPercent > 100 || typeof v.active !== 'boolean') {
      return NextResponse.json({ error: 'Please enter valid vehicle details and prices (maximum two decimal places).' }, { status: 400 });
    }
    const vehicle: ManagedVehicle = { id: v.id, name: v.name.trim(), category: v.category, model: v.model.trim(), passengers: v.passengers, luggage: v.luggage, baseCad: v.baseCad, perKmCad: v.perKmCad, hourlyCad: v.hourlyCad, includedKm: v.includedKm, minHours: v.minHours, taxPercent: v.taxPercent, active: v.active };
    if (!await saveManagedVehicle(vehicle)) return NextResponse.json({ error: 'Vehicle not found.' }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch { return NextResponse.json({ error: 'Unable to save vehicle.' }, { status: 503 }); }
}
