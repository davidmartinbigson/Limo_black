import { cookies, headers } from 'next/headers';
import { SESSION_COOKIE_NAME, verifySessionToken } from '@/lib/jwt';
import { findUserByEmail } from '@/lib/serverDb';
export async function paymentUser() {
  const h = await headers();
  try { if (!h.get('origin') || new URL(h.get('origin')!).host !== (h.get('x-forwarded-host') || h.get('host'))) return null; } catch { return null; }
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  const session = token ? await verifySessionToken(token) : null;
  if (!session) return null;
  const user = await findUserByEmail(session.email);
  if (!user || user.id !== session.id) return null;
  // Only administrators may use checkout during the controlled trial. Public
  // checkout requires a deliberate code change after fares and testing are ready.
  if (user.role !== 'admin') return null;
  return user;
}
