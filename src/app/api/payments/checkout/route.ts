import { NextResponse } from 'next/server';
import { getPendingPaymentAttempt, attachPaymentSession } from '@/lib/serverDb';
import { paymentUser } from '@/lib/paymentRequest';
import { createCheckoutSession } from '@/lib/stripePayments';
export async function POST(req: Request) {
  // Explicit opt-in prevents incomplete configuration from collecting live payments.
  if (process.env.PAYMENTS_ENABLED !== 'true') return NextResponse.json({ error: 'Online payment is not available yet.' }, { status: 503 });
  try {
    const user = await paymentUser();
    if (!user) return NextResponse.json({ error: 'Sign in required.' }, { status: 403 });
    const { quoteId } = await req.json();
    if (typeof quoteId !== 'string' || !/^[a-f0-9-]{36}$/i.test(quoteId)) return NextResponse.json({ error: 'Invalid quote.' }, { status: 400 });
    const quote = await getPendingPaymentAttempt(quoteId, user.email);
    if (!quote) return NextResponse.json({ error: 'Quote expired or unavailable. Please request a new quote.' }, { status: 404 });
    const session = await createCheckoutSession({ reference: String(quote.reference), attemptId: String(quote.id), amountCents: Number(quote.amountCents), customerEmail: user.email });
    if (!session.url) throw new Error('No checkout URL');
    await attachPaymentSession(quoteId, session.id);
    return NextResponse.json({ url: session.url }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return NextResponse.json({ error: 'Checkout unavailable. Please try again.' }, { status: 503 }); }
}
