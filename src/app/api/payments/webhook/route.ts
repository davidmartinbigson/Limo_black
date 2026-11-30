import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { verifyStripeEvent } from '@/lib/stripePayments';
import { recordPaidCheckout } from '@/lib/serverDb';

export const runtime = 'nodejs';
export async function POST(req: Request) {
  const signature = req.headers.get('stripe-signature');
  if (!signature) return NextResponse.json({ error: 'Missing signature' }, { status: 400 });
  let event: Stripe.Event;
  try { event = verifyStripeEvent(await req.text(), signature); }
  catch { return NextResponse.json({ error: 'Invalid signature or configuration' }, { status: 400 }); }
  if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') return NextResponse.json({ received: true });
  const session = event.data.object as Stripe.Checkout.Session;
  const id = session.metadata?.payment_attempt_id;
  const reference = session.metadata?.booking_reference;
  const expectedLive = process.env.STRIPE_SECRET_KEY?.includes('_live_');
  if (event.livemode !== expectedLive || session.payment_status !== 'paid' || session.currency !== 'cad' || !id || !/^[a-f0-9-]{36}$/i.test(id) || !reference || !/^LB-[A-F0-9]{16}$/.test(reference) || !Number.isSafeInteger(session.amount_total) || !session.amount_total || session.client_reference_id !== reference) return NextResponse.json({ error: 'Unrecognized payment' }, { status: 400 });
  try {
    const recorded = await recordPaidCheckout({ id, reference, sessionId: session.id, amountCents: session.amount_total });
    if (!recorded) return NextResponse.json({ error: 'Payment does not match a booking' }, { status: 409 });
    return NextResponse.json({ received: true });
  } catch { return NextResponse.json({ error: 'Could not record payment' }, { status: 503 }); }
}
