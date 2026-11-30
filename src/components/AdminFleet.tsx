'use client';

import { useEffect, useState } from 'react';
import type { ManagedVehicle } from '@/lib/serverDb';

const empty: ManagedVehicle = { id: '', name: '', model: '', category: 'sedan', passengers: 3, luggage: 2, baseCad: 0, perKmCad: 0, hourlyCad: 0, includedKm: 0, minHours: 1, taxPercent: 0, active: false };
const field = 'mt-1 block w-full rounded-lg border border-white/25 bg-[#101114] px-3 py-2 text-white';

export default function AdminFleet() {
  const [vehicles, setVehicles] = useState<ManagedVehicle[]>([]);
  const [form, setForm] = useState<ManagedVehicle>(empty);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function load() {
    const res = await fetch('/api/admin/fleet', { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not load vehicles.');
    setVehicles(data.vehicles);
  }
  useEffect(() => { load().catch(e => setError(e.message)).finally(() => setLoading(false)); }, []);
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(''); setMessage('');
    try {
      const res = await fetch('/api/admin/fleet', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save vehicle.');
      setForm(empty); setMessage('Vehicle saved.');
      try { await load(); } catch { setError('Saved, but could not refresh the list. Reload the page.'); }
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save vehicle.'); }
    finally { setBusy(false); }
  }
  return <section className="rounded-xl border border-white/20 bg-[#121315] p-6">
    <h2 className="text-xl font-bold">Fleet / Vehicles</h2>
    <p className="mt-2 text-sm text-amber-200">Set your own CAD rates and applicable tax for each vehicle. These settings are not yet connected to customer bookings or payments.</p>
    {error && <p role="alert" className="mt-4 text-sm text-red-300">{error}</p>}{message && <p role="status" className="mt-4 text-sm text-green-300">{message}</p>}
    <div className="mt-5 space-y-3">{loading ? <p>Loading vehicles…</p> : vehicles.length === 0 ? <p className="text-sm text-white/60">No vehicles added yet.</p> : vehicles.map(v => <div key={v.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/15 p-4"><div><strong>{v.name}</strong><p className="text-sm text-white/65">{v.model} · {v.passengers} passengers · {v.active ? 'Active' : 'Inactive'}</p><p className="text-sm text-white/65">Base CAD ${v.baseCad.toFixed(2)} · per km ${v.perKmCad.toFixed(2)} · per hour ${v.hourlyCad.toFixed(2)} · {v.includedKm} km included · minimum {v.minHours} hours · tax {v.taxPercent}%</p></div><button type="button" onClick={() => { setForm(v); setMessage(''); }} className="rounded border border-[#e6b03c] px-4 py-2 text-sm">Edit</button></div>)}</div>
    <form onSubmit={save} className="mt-6 space-y-4 rounded-xl border border-white/15 p-4"><h3 className="font-bold">{form.id ? 'Edit vehicle' : 'Add vehicle'}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm">Vehicle name<input className={field} required maxLength={100} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
        <label className="text-sm">Model<input className={field} required maxLength={120} value={form.model} onChange={e => setForm({ ...form, model: e.target.value })} /></label>
        <label className="text-sm">Category<select className={field} value={form.category} onChange={e => setForm({ ...form, category: e.target.value as ManagedVehicle['category'] })}><option value="sedan">Sedan</option><option value="suv">SUV</option><option value="van">Van</option></select></label>
        {([['passengers', 'Passengers', 1, 14, '1'], ['luggage', 'Luggage', 0, 30, '1'], ['baseCad', 'Base fare (CAD)', 0, 100000, '0.01'], ['perKmCad', 'Per km (CAD)', 0, 100000, '0.01'], ['hourlyCad', 'Per hour (CAD)', 0, 100000, '0.01'], ['includedKm', 'Kilometres included in base fare', 0, 10000, '1'], ['minHours', 'Minimum hourly booking hours', 1, 24, '1'], ['taxPercent', 'Tax rate (%)', 0, 100, '0.01']] as const).map(([key, label, min, max, step]) => <label key={key} className="text-sm">{label}<input className={field} type="number" required min={min} max={max} step={step} value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value === '' ? '' : Number(e.target.value) })} /></label>)}
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} /> Active</label>
      <div className="flex gap-3"><button disabled={busy} className="rounded-lg bg-[#e6b03c] px-5 py-2 font-bold text-black disabled:opacity-50">{busy ? 'Saving…' : 'Save vehicle'}</button>{form.id && <button type="button" onClick={() => setForm(empty)} className="rounded-lg border border-white/25 px-5 py-2">Cancel edit</button>}</div>
    </form>
  </section>;
}
