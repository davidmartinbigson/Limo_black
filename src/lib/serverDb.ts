import { neon } from "@neondatabase/serverless";
import bcrypt from "bcryptjs";

export interface StoredUser {
  id: string;
  name: string;
  email: string;
  phone: string;
  passwordHash: string;
  role: "customer" | "admin";
  company?: string;
  gstNumber?: string;
  createdAt: string;
}

export interface StoredBookingRow {
  reference: string;
  userEmail: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

interface MemoryStore {
  users: Map<string, StoredUser>;
  bookings: Map<string, StoredBookingRow>;
  profiles: Map<string, Record<string, unknown>>;
  authAttempts: Map<string, { count: number; until: number }>;
  seeded: boolean;
}

declare global {
  // eslint-disable-next-line no-var
  var __limoBlackMemStore: MemoryStore | undefined;
}

function getMemStore(): MemoryStore {
  if (!globalThis.__limoBlackMemStore) {
    globalThis.__limoBlackMemStore = {
      users: new Map(),
      bookings: new Map(),
      profiles: new Map(),
      authAttempts: new Map(),
      seeded: false,
    };
  }
  return globalThis.__limoBlackMemStore;
}

export function getPostgresUrl(): string | null {
  return (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.NEON_DATABASE_URL ||
    null
  );
}

let pgSchemaReady = false;

async function getPgClient() {
  const url = getPostgresUrl();
  if (!url) {
    if (process.env.NODE_ENV === "production") throw new Error("Database is not configured");
    return null;
  }
  const sql = neon(url);
  if (!pgSchemaReady) {
    await sql`
      CREATE TABLE IF NOT EXISTS limo_users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        phone TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'customer',
        company TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS limo_bookings (
        reference TEXT PRIMARY KEY,
        user_email TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `;
    await sql`CREATE TABLE IF NOT EXISTS limo_profiles (user_id TEXT PRIMARY KEY REFERENCES limo_users(id) ON DELETE CASCADE, payload JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
    await sql`CREATE TABLE IF NOT EXISTS limo_auth_limits (key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at TIMESTAMPTZ NOT NULL)`;
    pgSchemaReady = true;
  }
  return sql;
}

export async function findUserByEmail(
  rawEmail: string
): Promise<StoredUser | null> {
  const email = rawEmail.trim().toLowerCase();
  const sql = await getPgClient();
  if (sql) {
    const rows = await sql`
      SELECT id, name, email, phone, password_hash, role, company, created_at
      FROM limo_users
      WHERE email = ${email}
      LIMIT 1;
    `;
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: String(r.id),
      name: String(r.name),
      email: String(r.email),
      phone: String(r.phone),
      passwordHash: String(r.password_hash),
      role: r.role === "admin" ? "admin" : "customer",
      company: r.company ? String(r.company) : undefined,
      createdAt: String(r.created_at),
    };
  }

  return getMemStore().users.get(email) || null;
}

export async function createUserAccount(input: {
  name: string;
  email: string;
  phone: string;
  password: string;
  company?: string;
}): Promise<StoredUser> {
  const email = input.email.trim().toLowerCase();
  const id = crypto.randomUUID();
  const passwordHash = await bcrypt.hash(input.password, 10);
  // Public signup must never grant administrative privileges.
  const role: "customer" | "admin" = "customer";
  const createdAt = new Date().toISOString();

  const user: StoredUser = {
    id,
    name: input.name.trim(),
    email,
    phone: input.phone.trim(),
    passwordHash,
    role,
    company: input.company?.trim() || undefined,
    createdAt,
  };

  const sql = await getPgClient();
  if (sql) {
    await sql`
      INSERT INTO limo_users (id, name, email, phone, password_hash, role, company)
      VALUES (${user.id}, ${user.name}, ${user.email}, ${user.phone}, ${user.passwordHash}, ${user.role}, ${user.company || null});
    `;
    return user;
  }

  getMemStore().users.set(email, user);
  return user;
}

export async function saveBookingRecord(
  reference: string,
  userEmail: string,
  payload: Record<string, unknown>
): Promise<void> {
  const email = userEmail.trim().toLowerCase();
  const sql = await getPgClient();
  if (sql) {
    const rows = await sql`
      INSERT INTO limo_bookings (reference, user_email, payload)
      VALUES (${reference}, ${email}, ${JSON.stringify(payload)}::jsonb)
      ON CONFLICT (reference) DO NOTHING
      RETURNING reference;
    `;
    if (!rows.length) throw new Error("Booking cannot be updated");
    return;
  }

  const existing = getMemStore().bookings.get(reference);
  if (existing) throw new Error("Booking already exists");
  getMemStore().bookings.set(reference, {
    reference,
    userEmail: email,
    payload,
    createdAt: new Date().toISOString(),
  });
}

export async function listBookingsForUser(
  userEmail: string,
  isAdmin: boolean
): Promise<Record<string, unknown>[]> {
  const email = userEmail.trim().toLowerCase();
  const sql = await getPgClient();
  if (sql) {
    const rows = isAdmin
      ? await sql`SELECT payload FROM limo_bookings ORDER BY created_at DESC LIMIT 200;`
      : await sql`SELECT payload FROM limo_bookings WHERE user_email = ${email} ORDER BY created_at DESC LIMIT 100;`;
    return rows.map((r) => (r.payload || {}) as Record<string, unknown>);
  }

  const all = Array.from(getMemStore().bookings.values());
  const filtered = isAdmin
    ? all
    : all.filter((b) => b.userEmail === email);
  return filtered.reverse().map((b) => b.payload);
}

// Updates only the authenticated owner's active booking; never replaces its owner or fare.
export async function cancelOwnedBooking(reference: string, email: string): Promise<Record<string, unknown> | null> {
  const sql = await getPgClient();
  const owner = email.trim().toLowerCase();
  if (sql) {
    const rows = await sql`UPDATE limo_bookings SET payload = jsonb_set(payload, '{status}', '"Cancelled"'::jsonb)
      WHERE reference = ${reference} AND user_email = ${owner}
      AND payload->>'status' NOT IN ('Cancelled', 'Completed') AND COALESCE(payload->>'paymentStatus', '') <> 'paid' RETURNING payload`;
    return rows.length ? rows[0].payload as Record<string, unknown> : null;
  }
  const record = getMemStore().bookings.get(reference);
  if (!record || record.userEmail !== owner || record.payload.paymentStatus === "paid" || ["Cancelled", "Completed"].includes(String(record.payload.status))) return null;
  record.payload = { ...record.payload, status: "Cancelled" };
  return record.payload;
}

export async function getUserProfile(id: string): Promise<Record<string, unknown>> {
  const sql = await getPgClient();
  if (sql) { const rows = await sql`SELECT payload FROM limo_profiles WHERE user_id = ${id}`; return rows.length ? rows[0].payload as Record<string, unknown> : {}; }
  return getMemStore().profiles.get(id) || {};
}
export async function setUserProfile(id: string, profile: Record<string, unknown>): Promise<void> {
  const sql = await getPgClient();
  if (sql) { await sql`INSERT INTO limo_profiles (user_id, payload) VALUES (${id}, ${JSON.stringify(profile)}::jsonb) ON CONFLICT (user_id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`; return; }
  getMemStore().profiles.set(id, profile);
}

export async function rescheduleOwnedBooking(reference: string, email: string, time: string, notes: string): Promise<Record<string, unknown> | null> {
  const sql = await getPgClient();
  const owner = email.trim().toLowerCase();
  if (sql) {
    const rows = await sql`UPDATE limo_bookings SET payload = jsonb_set(jsonb_set(payload, '{time}', to_jsonb(${time}::text)), '{cabin,notes}', to_jsonb(${notes}::text))
      WHERE reference = ${reference} AND user_email = ${owner} AND payload->>'status' = 'Confirmed' AND jsonb_typeof(payload->'cabin') = 'object' RETURNING payload`;
    return rows.length ? rows[0].payload as Record<string, unknown> : null;
  }
  const record = getMemStore().bookings.get(reference);
  if (!record || record.userEmail !== owner || record.payload.status !== "Confirmed" || !record.payload.cabin || typeof record.payload.cabin !== "object") return null;
  record.payload = { ...record.payload, time, cabin: { ...(record.payload.cabin as Record<string, unknown>), notes } };
  return record.payload;
}

// Initial owner is created only after a secret supplied through server configuration is verified.
export async function bootstrapOwner(password: string): Promise<StoredUser | null> {
  const bootstrap = process.env.OWNER_BOOTSTRAP_PASSWORD;
  if (!bootstrap || bootstrap.length < 12 || Buffer.byteLength(bootstrap, "utf8") > 72) return null;
  const { timingSafeEqual } = await import("crypto");
  const a = Buffer.from(password); const b = Buffer.from(bootstrap);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const email = "owner@limoblack.invalid";
  if (await findUserByEmail(email)) return null;
  const sql = await getPgClient();
  if (!sql) return null;
  const id = crypto.randomUUID();
  const hash = await bcrypt.hash(password, 12);
  const rows = await sql`INSERT INTO limo_users (id, name, email, phone, password_hash, role) VALUES (${id}, 'Owner', ${email}, '', ${hash}, 'admin') ON CONFLICT (email) DO NOTHING RETURNING id`;
  return rows.length ? findUserByEmail(email) : null;
}

export async function consumeLoginAttempt(identifier: string): Promise<boolean> {
  const { createHash } = await import("crypto");
  const key = createHash("sha256").update(identifier.toLowerCase()).digest("hex");
  const sql = await getPgClient();
  if (sql) {
    const rows = await sql`INSERT INTO limo_auth_limits (key, attempts, expires_at) VALUES (${key}, 1, NOW() + INTERVAL '15 minutes') ON CONFLICT (key) DO UPDATE SET attempts = CASE WHEN limo_auth_limits.expires_at < NOW() THEN 1 ELSE limo_auth_limits.attempts + 1 END, expires_at = CASE WHEN limo_auth_limits.expires_at < NOW() THEN NOW() + INTERVAL '15 minutes' ELSE limo_auth_limits.expires_at END RETURNING attempts`;
    return Number(rows[0].attempts) <= 10;
  }
  const store = getMemStore().authAttempts; let current = store.get(key);
  if (!current || current.until < Date.now()) current = { count: 0, until: Date.now() + 900000 };
  current.count++; store.set(key, current); return current.count <= 10;
}
export async function clearLoginAttempts(identifier: string): Promise<void> {
  const { createHash } = await import("crypto"); const key = createHash("sha256").update(identifier.toLowerCase()).digest("hex");
  const sql = await getPgClient(); if (sql) await sql`DELETE FROM limo_auth_limits WHERE key = ${key}`; else getMemStore().authAttempts.delete(key);
}

// Owner operations use persistent PostgreSQL only; never silently fall back to a fake store.
async function adminDb() {
  const sql = await getPgClient();
  if (!sql) throw new Error('Database is not configured');
  await sql`CREATE TABLE IF NOT EXISTS limo_drivers (id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', vehicle_model TEXT NOT NULL DEFAULT '', plate TEXT NOT NULL DEFAULT '', active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
  await sql`CREATE TABLE IF NOT EXISTS limo_driver_auth (driver_id TEXT PRIMARY KEY REFERENCES limo_drivers(id) ON DELETE CASCADE, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, approved BOOLEAN NOT NULL DEFAULT FALSE, token_version INTEGER NOT NULL DEFAULT 1)`;
  return sql;
}
export async function getAdminData() {
  const sql = await adminDb();
  const [bookings, drivers, customers] = await Promise.all([
    sql`SELECT payload FROM limo_bookings ORDER BY created_at DESC`,
    sql`SELECT d.id, d.name, d.phone, COALESCE(a.email, d.email) AS email, d.vehicle_model AS "vehicleModel", d.plate, d.active, d.created_at AS "createdAt", a.approved, (a.driver_id IS NOT NULL) AS "hasLogin" FROM limo_drivers d LEFT JOIN limo_driver_auth a ON a.driver_id = d.id ORDER BY d.created_at DESC`,
    sql`SELECT u.id, u.name, u.email, u.phone, u.company, u.created_at AS "createdAt", COUNT(b.reference)::int AS "bookingCount" FROM limo_users u LEFT JOIN limo_bookings b ON b.user_email = u.email WHERE u.role = 'customer' GROUP BY u.id ORDER BY u.created_at DESC`
  ]);
  return { bookings: bookings.map(row => row.payload), drivers, customers };
}
export async function createDriverAccount(input: { name: string; phone: string; email: string; vehicleModel: string; plate: string; password: string }, approved: boolean) {
  const sql = await adminDb();
  const hash = await bcrypt.hash(input.password, 12);
  const id = crypto.randomUUID();
  // A single statement ensures a duplicate login cannot leave an orphaned driver.
  await sql`WITH new_driver AS (INSERT INTO limo_drivers (id, name, phone, email, vehicle_model, plate, active) VALUES (${id}, ${input.name}, ${input.phone}, ${input.email}, ${input.vehicleModel}, ${input.plate}, ${approved}) RETURNING id) INSERT INTO limo_driver_auth (driver_id, email, password_hash, approved) SELECT id, ${input.email}, ${hash}, ${approved} FROM new_driver`;
}
export async function setDriverCredentials(id: string, email: string, password: string) {
  const sql = await adminDb(); const hash = await bcrypt.hash(password, 12);
  const rows = await sql`INSERT INTO limo_driver_auth (driver_id, email, password_hash, approved) SELECT d.id, ${email}, ${hash}, TRUE FROM limo_drivers d WHERE d.id = ${id} AND NOT EXISTS (SELECT 1 FROM limo_driver_auth a WHERE a.driver_id = d.id AND a.approved = FALSE) ON CONFLICT (driver_id) DO UPDATE SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash, token_version = limo_driver_auth.token_version + 1 RETURNING driver_id`;
  return rows.length > 0;
}
export async function approveDriver(id: string) {
  const sql = await adminDb();
  const rows = await sql`WITH approved AS (UPDATE limo_driver_auth SET approved = TRUE, token_version = token_version + 1 WHERE driver_id = ${id} AND approved = FALSE RETURNING driver_id) UPDATE limo_drivers SET active = TRUE WHERE id IN (SELECT driver_id FROM approved) RETURNING id`;
  return rows.length > 0;
}
export async function findDriverLogin(email: string) {
  const sql = await adminDb();
  const rows = await sql`SELECT d.id, d.name, d.phone, d.active, a.email, a.password_hash AS "passwordHash", a.approved, a.token_version AS "tokenVersion" FROM limo_driver_auth a JOIN limo_drivers d ON d.id = a.driver_id WHERE a.email = ${email} LIMIT 1`;
  return rows[0] || null;
}
export async function getDriverSession(id: string, version: number) {
  const sql = await adminDb();
  const rows = await sql`SELECT d.id, d.name, d.phone, a.email, a.token_version AS "tokenVersion" FROM limo_drivers d JOIN limo_driver_auth a ON a.driver_id = d.id WHERE d.id = ${id} AND d.active = TRUE AND a.approved = TRUE AND a.token_version = ${version}`;
  return rows[0] || null;
}
export async function listDriverBookings(id: string, version: number) {
  const sql = await adminDb();
  const rows = await sql`SELECT b.payload FROM limo_bookings b JOIN limo_drivers d ON d.id = b.payload->'chauffeur'->>'driverId' JOIN limo_driver_auth a ON a.driver_id = d.id WHERE d.id = ${id} AND d.active = TRUE AND a.approved = TRUE AND a.token_version = ${version} ORDER BY b.created_at DESC`;
  // Return only fields required to fulfil assigned rides, not customer accounts or payment data.
  return rows.map(({ payload: p }) => ({ reference: p.reference, date: p.date, time: p.time, pickup: p.pickup, dropoff: p.dropoff, extraStops: p.extraStops, rideType: p.rideType, durationHours: p.durationHours, passengersCount: p.passengersCount, luggageCount: p.luggageCount, firstName: p.firstName, lastName: p.lastName, phone: p.phone, flightNumber: p.flightNumber, status: p.status, selectedClassId: p.selectedClassId, cabin: p.cabin }));
}
export async function changeDriverActive(id: string, active: boolean) {
  const sql = await adminDb();
  const rows = await sql`WITH revoked AS (UPDATE limo_driver_auth SET token_version = token_version + 1 WHERE driver_id = ${id} AND ${active} = FALSE RETURNING driver_id) UPDATE limo_drivers SET active = ${active} WHERE id = ${id} AND (${active} = FALSE OR NOT EXISTS (SELECT 1 FROM limo_driver_auth a WHERE a.driver_id = ${id} AND a.approved = FALSE)) RETURNING id`;
  return rows.length > 0;
}
export async function assignAdminDriver(reference: string, driverId: string) {
  const sql = await adminDb();
  const rows = await sql`UPDATE limo_bookings b SET payload = jsonb_set(jsonb_set(b.payload, '{chauffeur}', jsonb_build_object('name', d.name, 'phone', d.phone, 'vehicleModel', d.vehicle_model, 'plate', d.plate, 'rating', '', 'languages', '', 'driverId', d.id)), '{status}', to_jsonb('Chauffeur Assigned'::text)) FROM limo_drivers d WHERE b.reference = ${reference} AND d.id = ${driverId} AND d.active = TRUE AND b.payload->>'status' IN ('Confirmed', 'Chauffeur Assigned') RETURNING b.reference`;
  return rows.length > 0;
}
export async function changeAdminBookingStatus(reference: string, status: string) {
  const sql = await adminDb();
  // Compare current status in the update itself, avoiding overwriting concurrent changes.
  const rows = await sql`UPDATE limo_bookings SET payload = jsonb_set(payload, '{status}', to_jsonb(${status}::text)) WHERE reference = ${reference} AND (( ${status} = 'Chauffeur En Route' AND payload->>'status' = 'Chauffeur Assigned') OR (${status} = 'Chauffeur Arrived' AND payload->>'status' = 'Chauffeur En Route') OR (${status} = 'Completed' AND payload->>'status' = 'Chauffeur Arrived') OR (${status} = 'Cancelled' AND COALESCE(payload->>'paymentStatus', '') <> 'paid' AND payload->>'status' IN ('Confirmed', 'Chauffeur Assigned', 'Chauffeur En Route', 'Chauffeur Arrived'))) RETURNING reference`;
  return rows.length > 0;
}

export async function findOwnedBooking(reference: string, email: string): Promise<Record<string, unknown> | null> {
  const sql = await getPgClient();
  const owner = email.trim().toLowerCase();
  if (sql) {
    const rows = await sql`SELECT payload FROM limo_bookings WHERE reference = ${reference} AND user_email = ${owner} LIMIT 1`;
    return rows.length ? rows[0].payload as Record<string, unknown> : null;
  }
  const record = getMemStore().bookings.get(reference);
  return record?.userEmail === owner ? record.payload : null;
}

// Only the latest location is kept. Rows expire after 90 seconds without an update.
async function trackingDb() {
  const sql = await adminDb();
  await sql`CREATE TABLE IF NOT EXISTS limo_live_locations (driver_id TEXT PRIMARY KEY REFERENCES limo_drivers(id) ON DELETE CASCADE, reference TEXT NOT NULL REFERENCES limo_bookings(reference) ON DELETE CASCADE, session_id TEXT NOT NULL, latitude DOUBLE PRECISION NOT NULL, longitude DOUBLE PRECISION NOT NULL, accuracy DOUBLE PRECISION NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
  await sql`DELETE FROM limo_live_locations WHERE updated_at < NOW() - INTERVAL '90 seconds'`;
  return sql;
}
export async function writeTracking(id: string, version: number, reference: string, sessionId: string, latitude: number, longitude: number, accuracy: number, start: boolean) {
  const sql = await trackingDb();
  if (start) {
    const rows = await sql`INSERT INTO limo_live_locations (driver_id, reference, session_id, latitude, longitude, accuracy, updated_at)
      SELECT d.id, b.reference, ${sessionId}, ${latitude}, ${longitude}, ${accuracy}, NOW() FROM limo_bookings b JOIN limo_drivers d ON d.id = b.payload->'chauffeur'->>'driverId' JOIN limo_driver_auth a ON a.driver_id = d.id
      WHERE b.reference = ${reference} AND d.id = ${id} AND d.active AND a.approved AND a.token_version = ${version} AND b.payload->>'status' IN ('Chauffeur Assigned', 'Chauffeur En Route', 'Chauffeur Arrived')
      ON CONFLICT (driver_id) DO UPDATE SET reference = EXCLUDED.reference, session_id = EXCLUDED.session_id, latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude, accuracy = EXCLUDED.accuracy, updated_at = NOW() RETURNING driver_id`;
    return rows.length > 0;
  }
  const rows = await sql`UPDATE limo_live_locations l SET latitude = ${latitude}, longitude = ${longitude}, accuracy = ${accuracy}, updated_at = NOW() FROM limo_bookings b, limo_drivers d, limo_driver_auth a WHERE l.driver_id = ${id} AND l.reference = ${reference} AND l.session_id = ${sessionId} AND l.updated_at > NOW() - INTERVAL '90 seconds' AND b.reference = l.reference AND b.payload->'chauffeur'->>'driverId' = l.driver_id AND b.payload->>'status' IN ('Chauffeur Assigned', 'Chauffeur En Route', 'Chauffeur Arrived') AND d.id = l.driver_id AND d.active AND a.driver_id = d.id AND a.approved AND a.token_version = ${version} RETURNING l.driver_id`;
  return rows.length > 0;
}
export async function stopTracking(id: string, reference: string, sessionId: string) {
  const sql = await trackingDb();
  await sql`DELETE FROM limo_live_locations WHERE driver_id = ${id} AND reference = ${reference} AND session_id = ${sessionId}`;
}
export async function readTracking(reference: string, email: string, admin: boolean) {
  const sql = await trackingDb();
  const rows = await sql`SELECT l.latitude, l.longitude, l.accuracy, l.updated_at AS "updatedAt" FROM limo_live_locations l JOIN limo_bookings b ON b.reference = l.reference JOIN limo_drivers d ON d.id = l.driver_id JOIN limo_driver_auth a ON a.driver_id = d.id WHERE b.reference = ${reference} AND (${admin} OR b.user_email = ${email.toLowerCase()}) AND b.payload->'chauffeur'->>'driverId' = l.driver_id AND b.payload->>'status' IN ('Chauffeur Assigned', 'Chauffeur En Route', 'Chauffeur Arrived') AND d.active AND a.approved AND l.updated_at > NOW() - INTERVAL '90 seconds'`;
  return rows[0] || null;
}

export interface ManagedVehicle {
  id: string;
  name: string;
  category: 'sedan' | 'suv' | 'van';
  model: string;
  passengers: number;
  luggage: number;
  baseCad: number;
  perKmCad: number;
  hourlyCad: number;
  includedKm: number;
  minHours: number;
  taxPercent: number;
  active: boolean;
}

async function fleetDb() {
  const sql = await getPgClient();
  if (!sql) throw new Error('Fleet management requires PostgreSQL');
  await sql`CREATE TABLE IF NOT EXISTS limo_fleet_vehicles (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL,
    model TEXT NOT NULL, passengers INTEGER NOT NULL, luggage INTEGER NOT NULL,
    base_cents INTEGER NOT NULL, per_km_cents INTEGER NOT NULL, hourly_cents INTEGER NOT NULL,
    active BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`;
  await sql`ALTER TABLE limo_fleet_vehicles ADD COLUMN IF NOT EXISTS included_km INTEGER NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE limo_fleet_vehicles ADD COLUMN IF NOT EXISTS min_hours INTEGER NOT NULL DEFAULT 1`;
  await sql`ALTER TABLE limo_fleet_vehicles ADD COLUMN IF NOT EXISTS tax_basis_points INTEGER NOT NULL DEFAULT 0`;
  return sql;
}

export async function listManagedVehicles(): Promise<ManagedVehicle[]> {
  const sql = await fleetDb();
  const rows = await sql`SELECT id, name, category, model, passengers, luggage, base_cents AS "baseCents", per_km_cents AS "perKmCents", hourly_cents AS "hourlyCents", included_km AS "includedKm", min_hours AS "minHours", tax_basis_points AS "taxBasisPoints", active FROM limo_fleet_vehicles ORDER BY created_at DESC, id`;
  return rows.map(r => ({ id: String(r.id), name: String(r.name), category: r.category as ManagedVehicle['category'], model: String(r.model), passengers: Number(r.passengers), luggage: Number(r.luggage), baseCad: Number(r.baseCents) / 100, perKmCad: Number(r.perKmCents) / 100, hourlyCad: Number(r.hourlyCents) / 100, includedKm: Number(r.includedKm), minHours: Number(r.minHours), taxPercent: Number(r.taxBasisPoints) / 100, active: Boolean(r.active) }));
}

export async function saveManagedVehicle(vehicle: ManagedVehicle): Promise<boolean> {
  const sql = await fleetDb();
  const base = Math.round(vehicle.baseCad * 100), perKm = Math.round(vehicle.perKmCad * 100), hourly = Math.round(vehicle.hourlyCad * 100);
  if (!vehicle.id) {
    await sql`INSERT INTO limo_fleet_vehicles (id, name, category, model, passengers, luggage, base_cents, per_km_cents, hourly_cents, included_km, min_hours, tax_basis_points, active) VALUES (${crypto.randomUUID()}, ${vehicle.name}, ${vehicle.category}, ${vehicle.model}, ${vehicle.passengers}, ${vehicle.luggage}, ${base}, ${perKm}, ${hourly}, ${vehicle.includedKm}, ${vehicle.minHours}, ${Math.round(vehicle.taxPercent * 100)}, ${vehicle.active})`;
    return true;
  }
  const rows = await sql`UPDATE limo_fleet_vehicles SET name=${vehicle.name}, category=${vehicle.category}, model=${vehicle.model}, passengers=${vehicle.passengers}, luggage=${vehicle.luggage}, base_cents=${base}, per_km_cents=${perKm}, hourly_cents=${hourly}, included_km=${vehicle.includedKm}, min_hours=${vehicle.minHours}, tax_basis_points=${Math.round(vehicle.taxPercent * 100)}, active=${vehicle.active} WHERE id=${vehicle.id} RETURNING id`;
  return rows.length > 0;
}

// A payment attempt owns an immutable server-created quote and booking snapshot.
// Pending attempts are intentionally not dispatchable bookings.
async function paymentDb() {
  const sql = await getPgClient();
  if (!sql) throw new Error('Payments require PostgreSQL');
  await sql`CREATE TABLE IF NOT EXISTS limo_payment_attempts (
    id TEXT PRIMARY KEY, reference TEXT UNIQUE NOT NULL, user_email TEXT NOT NULL,
    amount_cents INTEGER NOT NULL, payload JSONB NOT NULL,
    stripe_session_id TEXT UNIQUE, state TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), paid_at TIMESTAMPTZ
  )`;
  return sql;
}

export async function createPaymentAttempt(input: { id: string; reference: string; userEmail: string; amountCents: number; booking: Record<string, unknown> }) {
  const sql = await paymentDb();
  await sql`INSERT INTO limo_payment_attempts (id, reference, user_email, amount_cents, payload) VALUES (${input.id}, ${input.reference}, ${input.userEmail.toLowerCase()}, ${input.amountCents}, ${JSON.stringify(input.booking)}::jsonb)`;
}

export async function attachPaymentSession(id: string, sessionId: string) {
  const sql = await paymentDb();
  const rows = await sql`UPDATE limo_payment_attempts SET stripe_session_id=${sessionId} WHERE id=${id} AND (stripe_session_id IS NULL OR stripe_session_id=${sessionId}) RETURNING id`;
  if (!rows.length) throw new Error('Payment session mismatch');
}

export async function recordPaidCheckout(input: { id: string; reference: string; sessionId: string; amountCents: number }) {
  const sql = await paymentDb();
  // One database statement makes payment recording and booking creation atomic.
  // Re-delivery is safe; no client-provided success redirect changes payment state.
  const rows = await sql`WITH paid AS (
    UPDATE limo_payment_attempts SET state='paid', stripe_session_id=${input.sessionId}, paid_at=COALESCE(paid_at, NOW())
    WHERE id=${input.id} AND reference=${input.reference} AND amount_cents=${input.amountCents}
      AND state IN ('pending', 'paid') AND (stripe_session_id IS NULL OR stripe_session_id=${input.sessionId})
    RETURNING reference, user_email, payload
  ), booking AS (
    INSERT INTO limo_bookings (reference, user_email, payload)
    SELECT reference, user_email, jsonb_set(payload, '{paymentStatus}', to_jsonb('paid'::text)) FROM paid
    ON CONFLICT (reference) DO NOTHING RETURNING reference
  ) SELECT reference FROM paid`;
  return rows.length > 0;
}

export async function getPendingPaymentAttempt(id: string, email: string) {
  const sql = await paymentDb();
  const rows = await sql`SELECT id, reference, user_email AS "userEmail", amount_cents AS "amountCents", stripe_session_id AS "stripeSessionId" FROM limo_payment_attempts WHERE id=${id} AND user_email=${email.toLowerCase()} AND state='pending' AND created_at > NOW() - INTERVAL '30 minutes'`;
  return rows[0] || null;
}
