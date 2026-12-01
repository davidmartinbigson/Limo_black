'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useBooking } from '@/context/BookingContext';
import CanadianAddressInput from '@/components/CanadianAddressInput';
import BookingDatePicker from '@/components/BookingDatePicker';
import BookingTimePicker from '@/components/BookingTimePicker';
import type { ManagedVehicle } from '@/lib/serverDb';

type Quote = { quoteId: string; reference: string; amountCents: number; taxCents: number; distanceMetres: number; pickupLabel: string; dropoffLabel: string };
const input = 'mt-1 w-full rounded-lg border border-white/25 bg-[#18191c] px-4 py-3 text-white';
const money = (c: number) => `CAD $${(c / 100).toFixed(2)}`;

export default function PaymentBookingPage() {
  const { draft, updateDraft, user } = useBooking();
  const [vehicles, setVehicles] = useState<ManagedVehicle[]>([]);
  const [vehicleId, setVehicleId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [quote, setQuote] = useState<Quote | null>(null);
  useEffect(() => {
    fetch('/api/fleet', { cache: 'no-store' }).then(async res => { const data = await res.json(); if (!res.ok) throw new Error(data.error || 'Unable to load vehicles.'); setVehicles(data.vehicles); }).catch(e => setError(e.message)).finally(() => setLoading(false));
  }, []);
  function change(patch: Parameters<typeof updateDraft>[0]) { setQuote(null); updateDraft(patch); }
  async function getQuote(e: React.FormEvent) {
    e.preventDefault(); setQuote(null); setError('');
    if (draft.rideType === 'oneway' && draft.pickup.trim() && draft.pickup.trim().replace(/\s+/g, ' ').toLowerCase() === draft.dropoff.trim().replace(/\s+/g, ' ').toLowerCase()) {
      setError('Pickup and destination must be different for a one-way ride. For a booking from one location, choose By the hour.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/payments/quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...draft, vehicleId }) });
      const data = await res.json(); if (!res.ok) throw new Error(data.error || 'Unable to calculate quote.'); setQuote(data);
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to calculate quote.'); } finally { setBusy(false); }
  }
  async function pay() {
    if (!quote) return; setBusy(true); setError('');
    try { const res = await fetch('/api/payments/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ quoteId: quote.quoteId }) }); const data = await res.json(); if (!res.ok || typeof data.url !== 'string') throw new Error(data.error || 'Unable to start checkout.'); const url = new URL(data.url); if (url.protocol !== 'https:' || url.hostname !== 'checkout.stripe.com') throw new Error('Invalid checkout address.'); window.location.assign(url.href); }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to start checkout.'); setBusy(false); }
  }
  return <main className="min-h-screen bg-[#090a0c] px-4 pb-16 pt-28 text-white"><div className="mx-auto max-w-4xl"><p className="text-sm uppercase tracking-widest text-[#e6bd62]">Limo Black</p><h1 className="mt-2 text-3xl font-bold">Book and pay</h1><p className="mt-3 text-sm text-white/70">Choose a vehicle and get a verified tax-inclusive quote before paying securely with Stripe. Dispatch is subject to confirmation.</p>
    {!user && <p className="mt-5 rounded-lg border border-amber-300/30 p-4 text-sm">Please <Link className="text-[#e8bd55] underline" href="/login">sign in</Link> before requesting a quote.</p>}
    {error && <p role="alert" className="mt-5 rounded-lg border border-red-400/50 p-4 text-red-200">{error}</p>}
    <form onSubmit={getQuote} className="mt-7 space-y-5 rounded-2xl border border-white/15 bg-[#121315] p-5 sm:p-8">
      <label className="block text-sm">Ride type<select className={input} value={draft.rideType} onChange={e => change({ rideType: e.target.value as 'oneway' | 'hourly' })}><option value="oneway">One way</option><option value="hourly">By the hour</option></select></label>
      <CanadianAddressInput darkSurface label="Pickup" value={draft.pickup} onChange={(pickup, coords) => change({ pickup, pickupCoords: coords || null })} />
      {draft.rideType === 'oneway' ? <CanadianAddressInput darkSurface label="Destination" value={draft.dropoff} onChange={(dropoff, coords) => change({ dropoff, dropoffCoords: coords || null })} /> : <label className="block text-sm">Hours<input className={input} type="number" min="1" max="24" required value={draft.durationHours} onChange={e => change({ durationHours: Number(e.target.value) })} /></label>}
      <div className="grid gap-4 sm:grid-cols-2"><div><p className="mb-2 text-sm">Pickup date</p><BookingDatePicker value={draft.date} onChange={date => change({ date })} /></div><div><p className="mb-2 text-sm">Pickup time</p><BookingTimePicker value={draft.time} onChange={time => change({ time })} /></div></div>
      <label className="block text-sm">Vehicle<select className={input} required value={vehicleId} onChange={e => { setVehicleId(e.target.value); setQuote(null); }}><option value="">{loading ? 'Loading…' : vehicles.length ? 'Select a vehicle' : 'No vehicles currently available'}</option>{vehicles.map(v => <option key={v.id} value={v.id}>{v.name} — {v.model} (up to {v.passengers} passengers)</option>)}</select></label>
      <div className="grid gap-4 sm:grid-cols-2"><label className="text-sm">Passengers<input className={input} type="number" min="1" max="14" required value={draft.passengersCount} onChange={e => change({ passengersCount: Number(e.target.value) })} /></label><label className="text-sm">Luggage<input className={input} type="number" min="0" max="30" required value={draft.luggageCount} onChange={e => change({ luggageCount: Number(e.target.value) })} /></label><label className="text-sm">First name<input className={input} required maxLength={100} value={draft.firstName} onChange={e => change({ firstName: e.target.value })} /></label><label className="text-sm">Last name<input className={input} required maxLength={100} value={draft.lastName} onChange={e => change({ lastName: e.target.value })} /></label><label className="text-sm">Phone<input className={input} required maxLength={50} value={draft.phone} onChange={e => change({ phone: e.target.value })} /></label></div>
      <p className="text-xs text-white/60">Round trips and additional stops are not available in online checkout. Please contact us for a quote.</p>
      <button disabled={busy || !user || !vehicleId} className="rounded-lg bg-[#e6b03c] px-6 py-3 font-bold text-black disabled:opacity-40">{busy ? 'Please wait…' : 'Get final quote'}</button>
    </form>
    {quote && <section className="mt-6 rounded-2xl border border-[#e6b03c]/50 p-6"><h2 className="text-xl font-bold">Review your quote</h2><p className="mt-2 text-white/70">Reference: {quote.reference} · Quote valid for 30 minutes</p><p className="mt-4 text-sm text-white/80">Please check pickup: {quote.pickupLabel}{quote.dropoffLabel && <> → {quote.dropoffLabel}</>}</p><p className="mt-2 text-xs text-amber-200">If the address is not correct, edit it and request a new quote before paying.</p><p className="mt-4 text-2xl font-bold">{money(quote.amountCents)}</p><p className="mt-1 text-sm text-white/65">Includes {money(quote.taxCents)} tax{draft.rideType === 'oneway' ? ` · road distance ${(quote.distanceMetres / 1000).toFixed(1)} km` : ''}</p><button type="button" onClick={pay} disabled={busy} className="mt-5 rounded-lg bg-[#e6b03c] px-6 py-3 font-bold text-black disabled:opacity-40">{busy ? 'Opening checkout…' : 'Continue to secure payment'}</button></section>}
  </div></main>;
}
