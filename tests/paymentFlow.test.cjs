const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const db = new PGlite();
const neon = () => async (parts, ...values) => (await db.query(parts.reduce((s, p, i) => s + (i ? `$${i}` : '') + p, ''), values)).rows;
const modules = {};
const oldLoad = Module._load;
Module._load = function(name, ...args) {
  if (name === '@neondatabase/serverless') return { neon };
  if (name === 'server-only') return {};
  if (name === 'next/server') return { NextResponse: { json: (body, init) => Response.json(body, init) } };
  if (name.startsWith('@/lib/')) { if (!(name in modules)) throw new Error(`Missing mock ${name}`); return modules[name]; }
  return oldLoad.call(this, name, ...args);
};
function importTS(file) {
  const m = new Module(file, module); m.filename = path.resolve(file); m.paths = module.paths;
  m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText, m.filename); return m.exports;
}
(async () => {
  process.env.PAYMENTS_ENABLED = 'true'; process.env.DATABASE_URL = 'postgres://isolated-test'; process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
  modules['@/lib/serverDb'] = importTS('src/lib/serverDb.ts');
  modules['@/lib/fare'] = importTS('src/lib/fare.ts');
  modules['@/lib/paymentRequest'] = { paymentUser: async () => ({ id: 'user1', email: 'rider@example.com' }) };
  modules['@/lib/roadDistance'] = { getRoadDistance: async () => ({ distanceMetres: 15000, pickupLabel: 'Pickup, Toronto, Canada', dropoffLabel: 'Dropoff, Toronto, Canada' }) };
  let sessionQuote;
  modules['@/lib/stripePayments'] = { createCheckoutSession: async quote => { sessionQuote = quote; return { id: 'cs_test_1', url: 'https://checkout.stripe.com/test' }; }, verifyStripeEvent: (raw, signature) => { if (signature !== 'valid') throw Error('bad signature'); return JSON.parse(raw); } };
  const quoteRoute = importTS('src/app/api/payments/quote/route.ts');
  const checkoutRoute = importTS('src/app/api/payments/checkout/route.ts');
  const webhookRoute = importTS('src/app/api/payments/webhook/route.ts');
  const store = modules['@/lib/serverDb'];
  await store.saveManagedVehicle({ id:'', name:'Test Sedan', model:'Sedan', category:'sedan', passengers:3, luggage:2, baseCad:100, perKmCad:2, hourlyCad:90, includedKm:10, minHours:2, taxPercent:13, active:true });
  const vehicleId = (await store.listManagedVehicles())[0].id;
  const post = (url, body, headers = {}) => new Request(`https://example.com/${url}`, { method:'POST', headers: { 'content-type':'application/json', ...headers }, body:JSON.stringify(body) });
  const sameRoute = await quoteRoute.POST(post('quote', { vehicleId, rideType:'oneway', pickup:'Airport', dropoff:'  AIRPORT  ', date:'2028-01-01', time:'12:00', passengersCount:2, luggageCount:1, firstName:'Test', lastName:'Customer', phone:'123' }));
  assert.equal(sameRoute.status, 400); assert.match((await sameRoute.json()).error, /must be different/);
  const hourly = await quoteRoute.POST(post('quote', { vehicleId, rideType:'hourly', pickup:'Airport', date:'2028-01-01', time:'12:00', durationHours:1, passengersCount:2, luggageCount:1, firstName:'Test', lastName:'Customer', phone:'123' }));
  assert.equal(hourly.status, 200); assert.equal((await hourly.json()).amountCents, 18000);
  const quoteRes = await quoteRoute.POST(post('quote', { vehicleId, rideType:'oneway', pickup:'A', dropoff:'B', date:'2028-01-01', time:'12:00', passengersCount:2, luggageCount:1, firstName:'Test', lastName:'Customer', phone:'123', totalUsd:0 }));
  assert.equal(quoteRes.status, 200); const quote = await quoteRes.json();
  assert.equal(quote.amountCents, 11000); // never trusts the submitted total
  assert.equal((await store.listBookingsForUser('rider@example.com', false)).length, 0);
  const checkoutRes = await checkoutRoute.POST(post('checkout', { quoteId:quote.quoteId, amountCents:1 }));
  assert.equal(checkoutRes.status, 200); assert.equal(sessionQuote.amountCents, 11000);
  const event = { type:'checkout.session.completed', livemode:false, data:{ object:{ id:'cs_test_1', payment_status:'paid', currency:'cad', amount_total:11000, client_reference_id:quote.reference, metadata:{ booking_reference:quote.reference, payment_attempt_id:quote.quoteId } } } };
  assert.equal((await webhookRoute.POST(post('webhook', event, { 'stripe-signature':'bad' }))).status, 400);
  assert.equal((await webhookRoute.POST(post('webhook', event, { 'stripe-signature':'valid' }))).status, 200);
  assert.equal((await webhookRoute.POST(post('webhook', event, { 'stripe-signature':'valid' }))).status, 200);
  const bookings = await store.listBookingsForUser('rider@example.com', false);
  assert.equal(bookings.length, 1); assert.equal(bookings[0].paymentStatus, 'paid'); assert.equal(bookings[0].totalUsd, 110);
  await db.close(); console.log('Mocked quote-to-webhook integration passed');
})().catch(async e => { console.error(e); await db.close(); process.exitCode = 1; });
