import { NextResponse } from 'next/server';
import { getPendingPaymentAttempt, attachPaymentSession } from '@/lib/serverDb';
import { paymentUser } from '@/lib/paymentRequest';
import { createCheckoutSession } from '@/lib/stripePayments';
export async function POST(req: Request) {
  // Explicit opt-in prevents incomplete configuration from collecting live payments.
  if (process.env.PAYMENTS_ENABLED !== 'true') return NextResponse.json({ error: 'Online payment is not available yet.' }, { status: 503 });
  let stage: 'authorization' | 'load' | 'stripe' | 'save' = 'authorization';
  try {
    const user = await paymentUser();
    if (!user) return NextResponse.json({ error: 'Sign in required.' }, { status: 403 });
    const { quoteId } = await req.json();
    if (typeof quoteId !== 'string' || !/^[a-f0-9-]{36}$/i.test(quoteId)) return NextResponse.json({ error: 'Invalid quote.' }, { status: 400 });
    stage = 'load';
    const quote = await getPendingPaymentAttempt(quoteId, user.email);
    if (!quote) return NextResponse.json({ error: 'Quote expired or unavailable. Please request a new quote.' }, { status: 404 });
    stage = 'stripe';
    const session = await createCheckoutSession({ reference: String(quote.reference), attemptId: String(quote.id), amountCents: Number(quote.amountCents), customerEmail: user.email });
    if (!session.url) throw new Error('No checkout URL');
    stage = 'save';
    await attachPaymentSession(quoteId, session.id);
    return NextResponse.json({ url: session.url }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    // Expose only a fixed diagnostic category, not provider messages or secrets.
    const kind = error && typeof error === 'object' && 'type' in error ? String(error.type) : '';
    const knownTypes: Record<string, string> = { StripeAuthenticationError: 'authentication', StripePermissionError: 'permission', StripeInvalidRequestError: 'request', StripeConnectionError: 'connection', StripeAPIError: 'provider' };
    const knownConfigurationErrors: Record<string, string> = {
      'Stripe is not configured': 'stripe-key-configuration',
      'Payment confirmation is not configured': 'webhook-configuration',
      'Payment site origin is not configured': 'site-origin-configuration',
      'Invalid payment site origin': 'site-origin-configuration',
      'Invalid payment quote': 'quote-validation',
    };
    const message = error instanceof Error ? error.message : '';
    const diagnostic = stage === 'stripe' ? knownTypes[kind] || knownConfigurationErrors[message] || 'configuration-or-provider' : stage;
    console.error(`Payment checkout failed: ${diagnostic}`);
    return NextResponse.json({ error: `Checkout unavailable (${diagnostic}). Please contact support.` }, { status: 503 });
  }
}
