import 'server-only';
import Stripe from 'stripe';

// No browser input may be used to determine the amount. Callers must load a
// validated, immutable quote from the database before creating a session.
export interface PaymentQuote {
  reference: string;
  attemptId: string;
  amountCents: number;
  customerEmail: string;
}

function stripeClient(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || !/^(sk|rk)_(test|live)_/.test(key)) throw new Error('Stripe is not configured');
  return new Stripe(key);
}

// The bootstrap administrator uses an internal .invalid address, not a mailbox.
// Let Stripe collect an actual email rather than prefilling that address.
export function stripePrefillEmail(email: string): string | undefined {
  return email.toLowerCase().endsWith('.invalid') ? undefined : email;
}

export async function createCheckoutSession(quote: PaymentQuote): Promise<Stripe.Checkout.Session> {
  if (!/^LB-[A-F0-9]{16}$/.test(quote.reference) || !/^[a-f0-9-]{36}$/i.test(quote.attemptId) || !Number.isSafeInteger(quote.amountCents) || quote.amountCents < 50 || quote.amountCents > 10000000 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(quote.customerEmail)) throw new Error('Invalid payment quote');
  // Do not accept money unless signed webhook handling is configured.
  if (!process.env.STRIPE_WEBHOOK_SECRET?.startsWith('whsec_')) throw new Error('Payment confirmation is not configured');
  // Fixed origin prevents open redirects based on Host/Origin headers.
  const origin = process.env.PAYMENT_SITE_ORIGIN;
  if (!origin) throw new Error('Payment site origin is not configured');
  const parsed = new URL(origin);
  if (parsed.protocol !== 'https:' || parsed.origin !== origin) throw new Error('Invalid payment site origin');
  return stripeClient().checkout.sessions.create({
    mode: 'payment',
    allowed_payment_method_types: ['card'],
    client_reference_id: quote.reference,
    customer_email: stripePrefillEmail(quote.customerEmail),
    line_items: [{ price_data: { currency: 'cad', unit_amount: quote.amountCents, product_data: { name: `Limo Black booking ${quote.reference}` } }, quantity: 1 }],
    metadata: { booking_reference: quote.reference, payment_attempt_id: quote.attemptId },
    success_url: `${origin}/account?payment=return`,
    cancel_url: `${origin}/account?payment=cancelled`,
  }, { idempotencyKey: `checkout-${quote.attemptId}` });
}

// Callers must process events durably and idempotently before responding 2xx.
export function verifyStripeEvent(rawBody: string, signature: string): Stripe.Event {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret || !webhookSecret.startsWith('whsec_')) throw new Error('Stripe webhook is not configured');
  return stripeClient().webhooks.constructEvent(rawBody, signature, webhookSecret);
}
