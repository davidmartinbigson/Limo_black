import { NextResponse } from 'next/server';
import { listManagedVehicles } from '@/lib/serverDb';
export async function GET() {
  try { return NextResponse.json({ vehicles: (await listManagedVehicles()).filter(v => v.active) }, { headers: { 'Cache-Control': 'no-store' } }); }
  catch { return NextResponse.json({ error: 'Vehicles are unavailable.' }, { status: 503 }); }
}
