import { createClient, SupabaseClient } from '@supabase/supabase-js'
import { Contact, ContactAddress } from '../types/contact'
import { CALL_OUTCOMES, type CallLog, type CallOutcome } from '../types/call'
import { SavedInvoice } from '../types/invoice'
import type { CustomStatusList } from '../types/status'
import { normalizePaidBy } from './invoiceNormalize'
import { normalizeTermsDays } from './invoiceTerms'
import { contactDedupKey, findDuplicateContact, mergeContact } from './utils'

export const SUPABASE_SCHEMA_SQL = `-- 1. Create table (safe to re-run)
create table if not exists contacts (
  id text primary key,
  name text default '',
  title text default '',
  company text default '',
  email text default '',
  extra_emails jsonb default '[]',
  phone_mobile text default '',
  phone_work text default '',
  phone_fax text default '',
  extra_phones jsonb default '[]',
  website text default '',
  instagram text default '',
  social_media jsonb default '{}',
  address text default '',
  city text default '',
  state text default '',
  zip text default '',
  country text default '',
  extra_addresses jsonb default '[]',
  area text default '',
  notes text default '',
  back_notes text default '',
  user_notes text default '',
  front_image text default '',
  back_image text default '',
  front_image_url text default '',
  back_image_url text default '',
  front_thumb_url text default '',
  dedupe_key text default '',
  stars integer default 0,
  visited boolean default false,
  is_customer boolean default false,
  followup_at timestamptz,
  followup_note text default '',
  is_old_customer boolean default false,
  updated_at timestamptz default now(),
  scanned_at text default '',
  created_at timestamptz default now()
);

-- 2. Make older tables match the current app
alter table contacts drop column if exists user_id;
alter table contacts add column if not exists dedupe_key text default '';
alter table contacts add column if not exists area text default '';
alter table contacts add column if not exists visited boolean default false;
alter table contacts add column if not exists is_customer boolean default false;
alter table contacts add column if not exists followup_at timestamptz;
alter table contacts add column if not exists followup_note text default '';
alter table contacts add column if not exists followup_notified_at timestamptz;
alter table contacts add column if not exists is_old_customer boolean default false;
alter table contacts add column if not exists sent_to_sheets boolean default false;
alter table contacts add column if not exists instagram text default '';
alter table contacts add column if not exists social_media jsonb default '{}';
alter table contacts add column if not exists extra_emails jsonb default '[]';
alter table contacts add column if not exists extra_phones jsonb default '[]';
alter table contacts add column if not exists extra_addresses jsonb default '[]';
alter table contacts add column if not exists front_thumb_url text default '';
alter table contacts add column if not exists custom_statuses jsonb default '[]';
alter table contacts add column if not exists hidden_statuses jsonb default '[]';
-- Who scanned each card. Every card scanned before this existed was AG.
alter table contacts add column if not exists scanned_by text default 'AG';
update contacts set scanned_by = 'AG' where scanned_by is null or scanned_by = '';

-- Shared app settings (custom status list, synced across devices)
create table if not exists app_settings (
  key text primary key,
  value jsonb not null default '{}',
  updated_at timestamptz default now()
);
alter table app_settings disable row level security;

-- Web push subscriptions (server sends reminders when app is closed)
create table if not exists push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  endpoint text unique not null,
  p256dh text not null,
  auth text not null,
  user_agent text default '',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table push_subscriptions disable row level security;
alter table contacts add column if not exists updated_at timestamptz default now();

-- 3. Backfill and enforce duplicate protection
update contacts
set dedupe_key = coalesce(
  nullif('email:' || lower(trim(email)), 'email:'),
  case
    when length(regexp_replace(coalesce(phone_mobile, phone_work, phone_fax, ''), '\\D', '', 'g')) >= 7
    then 'phone:' || regexp_replace(regexp_replace(coalesce(phone_mobile, phone_work, phone_fax, ''), '\\D', '', 'g'), '^1(?=\\d{10}$)', '')
  end,
  nullif('name-company:' || lower(trim(name)) || '|' || lower(trim(company)), 'name-company:|'),
  'id:' || id
)
where dedupe_key is null or dedupe_key = '';

delete from contacts
where id in (
  select id
  from (
    select id, row_number() over (
      partition by dedupe_key
      order by created_at desc, id desc
    ) as duplicate_rank
    from contacts
    where dedupe_key <> ''
  ) ranked
  where duplicate_rank > 1
);

create unique index if not exists contacts_dedupe_key_idx
on contacts (dedupe_key)
where dedupe_key <> '';

-- 4. Allow anonymous read/write (no auth used in this app)
alter table contacts disable row level security;

-- 5. Invoices table
create table if not exists invoices (
  id text primary key,
  contact_id text default '',
  company text default '',
  contact_name text default '',
  state text default '',
  city text default '',
  date text default '',
  doc_kind text default 'invoice',
  paid_by text default 'cash',
  terms_days integer default 0,
  items jsonb default '[]',
  shipping numeric default 0,
  total numeric default 0,
  notes text default '',
  invoice_number text default '',
  direction text default 'sale',
  contact_address text default '',
  contact_zip text default '',
  contact_phone text default '',
  saved_at timestamptz default now()
);
alter table invoices disable row level security;
-- Existing installs: add the payment-terms and shipping columns (safe to re-run).
alter table invoices add column if not exists terms_days integer default 0;
alter table invoices add column if not exists shipping numeric default 0;
alter table invoices add column if not exists invoice_number text default '';
alter table invoices add column if not exists direction text default 'sale';
alter table invoices add column if not exists contact_address text default '';
alter table invoices add column if not exists contact_zip text default '';
alter table invoices add column if not exists contact_phone text default '';

-- 6. Realtime sync (run once in Supabase SQL editor if live sync does not work)
alter table contacts replica identity full;
alter table invoices replica identity full;
do $$ begin
  alter publication supabase_realtime add table contacts;
exception when duplicate_object then null;
end $$;
do $$ begin
  alter publication supabase_realtime add table invoices;
exception when duplicate_object then null;
end $$;

-- 7. Charge accounts (AR) — separate from sales invoices above
create table if not exists charge_invoices (
  id text primary key,
  contact_id text not null,
  date text not null default '',
  total numeric not null default 0,
  note text default '',
  created_at timestamptz default now()
);
create table if not exists charge_invoice_items (
  id text primary key,
  invoice_id text not null,
  item_name text not null default '',
  quantity numeric not null default 1,
  unit_price numeric not null default 0
);
create table if not exists charge_payments (
  id text primary key,
  contact_id text not null,
  amount numeric not null default 0,
  date text not null default '',
  note text default '',
  created_at timestamptz default now()
);
alter table charge_invoices disable row level security;
alter table charge_invoice_items disable row level security;
alter table charge_payments disable row level security;

-- 8. Cold-call log — append-only, one row per call attempt
create table if not exists call_logs (
  id text primary key,
  contact_id text not null,
  called_at timestamptz not null default now(),
  outcome text not null default 'no-answer',
  note text default '',
  callback_at timestamptz,
  created_at timestamptz default now()
);
create index if not exists call_logs_contact_idx on call_logs (contact_id);
alter table call_logs disable row level security;`

/** Just the call_logs table — run this in Supabase SQL if call sync says the table is missing. */
export const CALL_LOGS_SCHEMA_SQL = `create table if not exists call_logs (
  id text primary key,
  contact_id text not null,
  called_at timestamptz not null default now(),
  outcome text not null default 'no-answer',
  note text default '',
  callback_at timestamptz,
  created_at timestamptz default now()
);
create index if not exists call_logs_contact_idx on call_logs (contact_id);
alter table call_logs disable row level security;`

export function isMissingCallLogsTableError(message: string): boolean {
  const m = message.toLowerCase()
  return m.includes('call_logs') && (
    m.includes('schema cache')
    || m.includes('could not find the table')
    || m.includes('does not exist')
  )
}

let client: SupabaseClient | null = null
let lastError = ''

export function initSupabase(url: string, key: string): void {
  client = url && key
    ? createClient(url, key, { realtime: { params: { eventsPerSecond: 20 } } })
    : null
  lastError = client ? '' : 'Supabase URL or anon key is missing'
}

export function getSupabaseClient(): SupabaseClient | null {
  return client
}

export function getLastSupabaseError(): string {
  return lastError
}

function rememberSupabaseError(prefix: string, err: unknown): void {
  const message =
    err && typeof err === 'object' && 'message' in err
      ? String((err as { message?: unknown }).message)
      : String(err)

  lastError = `${prefix}: ${message}`
}

export function ensureSupabaseClient(): SupabaseClient | null {
  if (client) return client

  const url = import.meta.env.VITE_SUPABASE_URL as string
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string

  if (url && key) {
    client = createClient(url, key)
    lastError = ''
    return client
  }

  lastError = 'Supabase env is missing. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Vercel.'
  return null
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function asAddressArray(value: unknown): ContactAddress[] {
  if (!Array.isArray(value)) return []
  return value.map((v) => {
    const a = (v ?? {}) as Record<string, unknown>
    return {
      address: String(a.address ?? ''),
      city: String(a.city ?? ''),
      state: String(a.state ?? ''),
      zip: String(a.zip ?? ''),
      country: String(a.country ?? ''),
    }
  })
}

export function mapContactRow(row: Record<string, unknown> | Contact): Contact {
  const r = row as Record<string, unknown>
  return {
    id: String(r.id ?? ''),
    name: String(r.name ?? ''),
    title: String(r.title ?? ''),
    company: String(r.company ?? ''),
    email: String(r.email ?? ''),
    extra_emails: asStringArray(r.extra_emails),
    phone_mobile: String(r.phone_mobile ?? ''),
    phone_work: String(r.phone_work ?? ''),
    phone_fax: String(r.phone_fax ?? ''),
    extra_phones: asStringArray(r.extra_phones),
    website: String(r.website ?? ''),
    instagram: String(r.instagram ?? ''),
    social_media: (r.social_media && typeof r.social_media === 'object' ? r.social_media : {}) as Record<string, string>,
    address: String(r.address ?? ''),
    city: String(r.city ?? ''),
    state: String(r.state ?? ''),
    zip: String(r.zip ?? ''),
    country: String(r.country ?? ''),
    extra_addresses: asAddressArray(r.extra_addresses),
    area: String(r.area ?? ''),
    notes: String(r.notes ?? ''),
    back_notes: String(r.back_notes ?? ''),
    user_notes: String(r.user_notes ?? ''),
    front_image: String(r.front_image ?? ''),
    back_image: String(r.back_image ?? ''),
    front_image_url: String(r.front_image_url ?? ''),
    back_image_url: String(r.back_image_url ?? ''),
    front_thumb_url: String(r.front_thumb_url ?? ''),
    stars: Number(r.stars ?? 0),
    scanned_at: String(r.scanned_at ?? ''),
    sent_to_sheets: Boolean(r.sent_to_sheets ?? false),
    visited: Boolean(r.visited ?? false),
    is_customer: Boolean(r.is_customer ?? false),
    is_old_customer: Boolean(r.is_old_customer ?? false),
    custom_statuses: asStringArray(r.custom_statuses),
    hidden_statuses: asStringArray(r.hidden_statuses),
    scanned_by: String(r.scanned_by ?? '') || 'AG',
    followup_at: r.followup_at ? String(r.followup_at) : undefined,
    followup_note: String(r.followup_note ?? ''),
    created_at: String(r.created_at ?? new Date().toISOString()),
    updated_at: r.updated_at ? String(r.updated_at) : undefined,
  }
}

function sanitizeContactForDB(contact: Contact): Record<string, unknown> {
  const now = new Date().toISOString()
  return {
    id:              contact.id,
    name:            contact.name,
    title:           contact.title,
    company:         contact.company,
    email:           contact.email,
    extra_emails:    contact.extra_emails ?? [],
    phone_mobile:    contact.phone_mobile,
    phone_work:      contact.phone_work,
    phone_fax:       contact.phone_fax,
    extra_phones:    contact.extra_phones ?? [],
    website:         contact.website,
    instagram:       contact.instagram ?? '',
    social_media:    contact.social_media ?? {},
    address:         contact.address,
    city:            contact.city,
    state:           contact.state,
    zip:             contact.zip,
    country:         contact.country,
    extra_addresses: contact.extra_addresses ?? [],
    area:            contact.area,
    notes:           contact.notes,
    back_notes:      contact.back_notes,
    user_notes:      contact.user_notes,
    front_image:     '',
    back_image:      '',
    front_image_url: contact.front_image_url,
    back_image_url:  contact.back_image_url,
    front_thumb_url: contact.front_thumb_url ?? '',
    dedupe_key:      contactDedupKey(contact),
    stars:           contact.stars,
    visited:         contact.visited ?? false,
    is_customer:     contact.is_customer ?? false,
    is_old_customer: contact.is_old_customer ?? false,
    custom_statuses: contact.custom_statuses ?? [],
    hidden_statuses: contact.hidden_statuses ?? [],
    scanned_by: contact.scanned_by || 'AG',
    sent_to_sheets:  contact.sent_to_sheets ?? false,
    followup_at:     contact.followup_at || null,
    followup_note:   contact.followup_note || '',
    updated_at:      contact.updated_at || now,
    scanned_at:      contact.scanned_at,
    created_at:      contact.created_at || now,
  }
}

function withoutDedupeKey(row: Record<string, unknown>): Record<string, unknown> {
  const { dedupe_key, ...rest } = row
  void dedupe_key
  return rest
}

function missingColumnFromError(error: { message?: string } | null): string | null {
  const message = error?.message ?? ''
  const quotedColumn = message.match(/'([^']+)' column/)
  if (quotedColumn?.[1]) return quotedColumn[1]

  const plainColumn = message.match(/column "([^"]+)"/)
  if (plainColumn?.[1]) return plainColumn[1]

  return null
}

async function upsertContactRow(
  sb: SupabaseClient,
  row: Record<string, unknown>,
  omitDedupeKey: boolean
): Promise<boolean> {
  let nextRow = omitDedupeKey ? withoutDedupeKey(row) : row
  const removedColumns = new Set<string>()

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { error } = await sb.from('contacts').upsert(nextRow, { onConflict: 'id' })

    if (!error) return true

    const missingColumn = missingColumnFromError(error)
    if (missingColumn && missingColumn in nextRow && !removedColumns.has(missingColumn)) {
      const { [missingColumn]: _removed, ...rest } = nextRow
      void _removed
      nextRow = rest
      removedColumns.add(missingColumn)
      continue
    }

    rememberSupabaseError('Supabase save failed', error)
    console.warn('Supabase upsert error:', error)
    return false
  }

  lastError = 'Supabase save failed: too many table schema mismatches. Run the SQL in Settings.'
  return false
}

export async function syncContactsFromDB(): Promise<Contact[]> {
  const sb = ensureSupabaseClient()
  if (!sb) return []

  const { data, error } = await sb
    .from('contacts')
    .select('*')
    .order('created_at', { ascending: false })

  if (error) {
    rememberSupabaseError('Supabase sync failed', error)
    throw error
  }
  return (data ?? []).map((row) => mapContactRow(row as Record<string, unknown>))
}

export async function findDuplicateContactInDB(contact: Contact): Promise<Contact | null> {
  const sb = ensureSupabaseClient()
  if (!sb) return null

  const key = contactDedupKey(contact)
  const { data, error } = await sb
    .from('contacts')
    .select('*')
    .eq('dedupe_key', key)
    .maybeSingle()

  const dedupeColumnMissing = Boolean(
    error?.code === '42703' ||
    error?.code === 'PGRST204' ||
    error?.message?.toLowerCase().includes('dedupe_key')
  )

  if (data) return mapContactRow(data as Record<string, unknown>)

  if (error && error.code !== 'PGRST116' && !dedupeColumnMissing) {
    rememberSupabaseError('Supabase duplicate check failed', error)
    console.warn('Supabase duplicate check error:', error)
    return null
  }

  if (!dedupeColumnMissing) return null

  const fallback = await sb.from('contacts').select('*')
  if (fallback.error) {
    rememberSupabaseError('Supabase duplicate check failed', fallback.error)
    console.warn('Supabase duplicate fallback error:', fallback.error)
    return null
  }

  return findDuplicateContact(contact, (fallback.data ?? []) as Contact[]) ?? null
}

export async function saveContactToDB(contact: Contact): Promise<'new' | 'merged' | false> {
  const sb = ensureSupabaseClient()
  if (!sb) return false

  let row = sanitizeContactForDB(contact)

  const { data: existing, error: lookupError } = await sb
    .from('contacts')
    .select('*')
    .eq('dedupe_key', contactDedupKey(contact))
    .maybeSingle()

  const dedupeColumnMissing = Boolean(
    lookupError?.code === '42703' ||
    lookupError?.code === 'PGRST204' ||
    lookupError?.message?.toLowerCase().includes('dedupe_key')
  )

  if (lookupError && lookupError.code !== 'PGRST116' && !dedupeColumnMissing) {
    console.warn('Supabase duplicate lookup error:', lookupError)
  }

  const wasMerged = existing && existing.id !== contact.id
  if (wasMerged) {
    const merged = mergeContact(mapContactRow(existing as Record<string, unknown>), contact)
    row = sanitizeContactForDB({ ...merged, id: String(existing.id) })
  }

  const ok = await upsertContactRow(sb, row, dedupeColumnMissing)
  if (!ok) return false
  return wasMerged ? 'merged' : 'new'
}

/** Allow server cron to send a new push after follow-up time is changed. */
export async function resetFollowupNotification(contactId: string): Promise<void> {
  const sb = ensureSupabaseClient()
  if (!sb) return
  const { error } = await sb.from('contacts').update({ followup_notified_at: null }).eq('id', contactId)
  if (error && !error.message?.includes('followup_notified_at')) {
    console.warn('resetFollowupNotification:', error.message)
  }
}

async function saveContactToDBForce(contact: Contact): Promise<'new' | false> {
  const sb = ensureSupabaseClient()
  if (!sb) return false
  const row = sanitizeContactForDB(contact)
  const ok = await upsertContactRow(sb, row, false)
  return ok ? 'new' : false
}

export async function saveContactsToDB(
  contacts: Contact[],
  opts?: { skipDedupe?: boolean }
): Promise<{
  ok: number
  merged: number
  failed: number
  error?: string
}> {
  if (!contacts.length) return { ok: 0, merged: 0, failed: 0 }

  const results = await Promise.allSettled(
    contacts.map((c) => opts?.skipDedupe ? saveContactToDBForce(c) : saveContactToDB(c))
  )

  let ok = 0
  let merged = 0
  let failed = 0

  results.forEach((r) => {
    if (r.status === 'fulfilled' && r.value === 'new') ok += 1
    else if (r.status === 'fulfilled' && r.value === 'merged') merged += 1
    else failed += 1
  })

  return { ok, merged, failed, error: failed ? lastError : undefined }
}

export async function deleteContactFromDB(id: string): Promise<boolean> {
  const sb = ensureSupabaseClient()
  if (!sb) return false

  const { error } = await sb.from('contacts').delete().eq('id', id)

  if (error) {
    rememberSupabaseError('Supabase delete failed', error)
    console.warn('Supabase delete error:', error)
    return false
  }

  return true
}

export async function testSupabaseConnection(): Promise<void> {
  const sb = ensureSupabaseClient()
  if (!sb) throw new Error(lastError || 'Supabase not configured')

  const { error } = await sb.from('contacts').select('id').limit(1)
  if (error) {
    rememberSupabaseError('Supabase test failed', error)
    throw error
  }
}

/** True when Supabase rejected a write because the column is not in the table yet. */
function isMissingColumnError(error: { message?: string } | null, column: string): boolean {
  return !!error?.message?.includes(column)
}

export async function saveInvoiceToDB(invoice: SavedInvoice): Promise<boolean> {
  const sb = ensureSupabaseClient()
  if (!sb) return false

  const row: Record<string, unknown> = {
    id:           invoice.id,
    contact_id:   invoice.contactId,
    company:      invoice.company,
    contact_name: invoice.contactName,
    state:        invoice.state,
    city:         invoice.city,
    date:         invoice.date,
    doc_kind:     invoice.docKind,
    paid_by:      invoice.paidBy,
    terms_days:   normalizeTermsDays(invoice.termsDays),
    items:        invoice.items,
    shipping:     invoice.shipping ?? 0,
    total:        invoice.total,
    notes:        invoice.notes,
    invoice_number: invoice.invoiceNumber ?? '',
    direction:    invoice.direction ?? 'sale',
    contact_address: invoice.contactAddress ?? '',
    contact_zip:  invoice.contactZip ?? '',
    contact_phone: invoice.contactPhone ?? '',
    saved_at:     invoice.saved_at,
  }

  let { error } = await sb.from('invoices').upsert(row, { onConflict: 'id' })

  // Older databases predate terms_days/shipping — save everything else rather than lose the invoice.
  if (isMissingColumnError(error, 'shipping')) {
    delete row.shipping
    console.warn('invoices.shipping column missing — run the migration in the schema comment')
    ;({ error } = await sb.from('invoices').upsert(row, { onConflict: 'id' }))
  }
  if (isMissingColumnError(error, 'terms_days')) {
    delete row.terms_days
    console.warn('invoices.terms_days column missing — run the migration in the schema comment')
    ;({ error } = await sb.from('invoices').upsert(row, { onConflict: 'id' }))
  }
  // Older databases predate the invoice-number / direction / captured-address columns.
  for (const col of ['invoice_number', 'direction', 'contact_address', 'contact_zip', 'contact_phone']) {
    if (isMissingColumnError(error, col)) {
      delete row[col]
      console.warn(`invoices.${col} column missing — run the migration in the schema comment`)
      ;({ error } = await sb.from('invoices').upsert(row, { onConflict: 'id' }))
    }
  }

  if (error) {
    rememberSupabaseError('Invoice save failed', error)
    console.warn('Supabase invoice upsert error:', error)
    return false
  }
  return true
}

export async function syncInvoicesFromDB(): Promise<SavedInvoice[]> {
  const sb = ensureSupabaseClient()
  if (!sb) return []

  const { data, error } = await sb
    .from('invoices')
    .select('*')
    .order('saved_at', { ascending: false })

  if (error) {
    rememberSupabaseError('Invoice sync failed', error)
    throw error
  }

  return (data ?? []).map((row) => ({
    id:          row.id,
    invoiceNumber: row.invoice_number || undefined,
    direction:   row.direction === 'purchase' ? 'purchase' : 'sale',
    contactId:   row.contact_id,
    company:     row.company,
    contactName: row.contact_name,
    state:       row.state,
    city:        row.city,
    contactAddress: row.contact_address || '',
    contactZip:  row.contact_zip || '',
    contactPhone: row.contact_phone || '',
    date:        row.date,
    docKind:     row.doc_kind,
    paidBy:      normalizePaidBy(row.paid_by),
    termsDays:   normalizeTermsDays(row.terms_days),
    items:       row.items ?? [],
    shipping:    Number(row.shipping ?? 0),
    total:       Number(row.total),
    notes:       row.notes,
    saved_at:    row.saved_at,
  })) as SavedInvoice[]
}

export async function updateInvoiceInDB(id: string, patch: Partial<SavedInvoice>): Promise<boolean> {
  const sb = ensureSupabaseClient()
  if (!sb) return false

  const dbPatch: Record<string, unknown> = {}
  if (patch.paidBy      !== undefined) dbPatch.paid_by      = patch.paidBy
  if (patch.termsDays   !== undefined) dbPatch.terms_days   = normalizeTermsDays(patch.termsDays)
  if (patch.notes       !== undefined) dbPatch.notes       = patch.notes
  if (patch.total       !== undefined) dbPatch.total       = patch.total
  if (patch.items       !== undefined) dbPatch.items       = patch.items
  if (patch.shipping    !== undefined) dbPatch.shipping    = patch.shipping
  if (patch.docKind     !== undefined) dbPatch.doc_kind    = patch.docKind
  if (patch.date        !== undefined) dbPatch.date        = patch.date
  if (patch.company     !== undefined) dbPatch.company     = patch.company
  if (patch.contactName !== undefined) dbPatch.contact_name = patch.contactName
  if (patch.state       !== undefined) dbPatch.state       = patch.state
  if (patch.city        !== undefined) dbPatch.city        = patch.city
  if (patch.contactId   !== undefined) dbPatch.contact_id  = patch.contactId
  if (patch.saved_at    !== undefined) dbPatch.saved_at    = patch.saved_at

  let { error } = await sb.from('invoices').update(dbPatch).eq('id', id)

  if (isMissingColumnError(error, 'shipping')) {
    delete dbPatch.shipping
    ;({ error } = await sb.from('invoices').update(dbPatch).eq('id', id))
  }
  if (isMissingColumnError(error, 'terms_days')) {
    delete dbPatch.terms_days
    ;({ error } = await sb.from('invoices').update(dbPatch).eq('id', id))
  }

  if (error) {
    rememberSupabaseError('Invoice update failed', error)
    console.warn('Supabase invoice update error:', error)
    return false
  }
  return true
}

export async function deleteInvoiceFromDB(id: string): Promise<boolean> {
  const sb = ensureSupabaseClient()
  if (!sb) return false

  const { error } = await sb.from('invoices').delete().eq('id', id)
  if (error) {
    rememberSupabaseError('Invoice delete failed', error)
    console.warn('Supabase invoice delete error:', error)
    return false
  }
  return true
}

// ─── Cold-call log ──────────────────────────────────────────────────────────

export function mapCallLogRow(row: Record<string, unknown>): CallLog {
  const outcome = String(row.outcome ?? 'no-answer') as CallOutcome
  return {
    id: String(row.id ?? ''),
    contact_id: String(row.contact_id ?? ''),
    called_at: String(row.called_at ?? new Date().toISOString()),
    outcome: outcome in CALL_OUTCOMES ? outcome : 'no-answer',
    note: String(row.note ?? ''),
    callback_at: row.callback_at ? String(row.callback_at) : undefined,
    created_at: String(row.created_at ?? row.called_at ?? new Date().toISOString()),
    synced: true,
  }
}

export async function saveCallLogToDB(log: CallLog): Promise<boolean> {
  const sb = ensureSupabaseClient()
  if (!sb) return false

  const { error } = await sb.from('call_logs').upsert({
    id: log.id,
    contact_id: log.contact_id,
    called_at: log.called_at,
    outcome: log.outcome,
    note: log.note,
    callback_at: log.callback_at ?? null,
    created_at: log.created_at,
  }, { onConflict: 'id' })

  if (error) {
    rememberSupabaseError('Call log save failed', error)
    console.warn('Supabase call log save error:', error)
    return false
  }
  return true
}

export async function syncCallLogsFromDB(): Promise<CallLog[]> {
  const sb = ensureSupabaseClient()
  if (!sb) return []

  const { data, error } = await sb
    .from('call_logs')
    .select('*')
    .order('called_at', { ascending: false })

  if (error) {
    rememberSupabaseError('Call log fetch failed', error)
    console.warn('Supabase call log fetch error:', error)
    return []
  }
  return (data ?? []).map((row) => mapCallLogRow(row as Record<string, unknown>))
}

export async function deleteCallLogFromDB(id: string): Promise<boolean> {
  const sb = ensureSupabaseClient()
  if (!sb) return false

  const { error } = await sb.from('call_logs').delete().eq('id', id)
  if (error) {
    rememberSupabaseError('Call log delete failed', error)
    console.warn('Supabase call log delete error:', error)
    return false
  }
  return true
}

export async function uploadCardPhoto(
  contactId: string,
  side: 'front' | 'back',
  base64: string,
  mimeType = 'image/jpeg',
  variant: 'full' | 'thumb' = 'full'
): Promise<string | null> {
  const sb = ensureSupabaseClient()
  if (!sb || !base64) return null
  try {
    const byteChars = atob(base64)
    const byteArray = new Uint8Array(byteChars.length)
    for (let i = 0; i < byteChars.length; i++) {
      byteArray[i] = byteChars.charCodeAt(i)
    }
    const blob = new Blob([byteArray], { type: mimeType })
    const path = variant === 'thumb' ? `${contactId}_${side}_thumb.jpg` : `${contactId}_${side}.jpg`

    // cacheControl is long-lived (1 year) since the same path is only ever
    // overwritten by a deliberate re-scan — this is what lets a device that's
    // already fetched an image skip re-downloading it on every subsequent
    // view, which is most of what was driving egress usage up.
    const { error } = await sb.storage
      .from('card-photos')
      .upload(path, blob, { upsert: true, contentType: mimeType, cacheControl: '31536000' })

    if (error) {
      rememberSupabaseError('Photo upload failed', error)
      console.warn('Photo upload error:', error)
      return null
    }

    const { data } = sb.storage.from('card-photos').getPublicUrl(path)
    return data?.publicUrl ?? null
  } catch (err) {
    rememberSupabaseError('Photo upload failed', err)
    console.warn('Photo upload failed:', err)
    return null
  }
}

// ─── Shared app settings (custom status list) ───────────────────────────────

const STATUS_SETTINGS_KEY = 'contact_statuses'

/** True when the app_settings table hasn't been created yet (run the SQL in Settings). */
function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  return error.code === '42P01' || error.code === 'PGRST205'
    || /app_settings/.test(error.message ?? '')
}

export async function fetchCustomStatusListFromDB(): Promise<CustomStatusList | null> {
  const sb = ensureSupabaseClient()
  if (!sb) return null
  const { data, error } = await sb
    .from('app_settings')
    .select('value')
    .eq('key', STATUS_SETTINGS_KEY)
    .maybeSingle()
  if (error) {
    if (!isMissingTableError(error)) console.warn('fetchCustomStatusList:', error.message)
    return null
  }
  const value = (data?.value ?? null) as Partial<CustomStatusList> | null
  if (!value) return null
  return {
    statuses: Array.isArray(value.statuses) ? value.statuses : [],
    deleted: Array.isArray(value.deleted) ? value.deleted.map(String) : [],
    updated_at: String(value.updated_at ?? ''),
    // Deleted / restored built-in statuses were dropped here, so other devices never saw them.
    builtIns: value.builtIns && typeof value.builtIns === 'object' ? value.builtIns : {},
  }
}

/** Returns false when there's no cloud, or the app_settings table is missing. */
export async function saveCustomStatusListToDB(list: CustomStatusList): Promise<boolean> {
  const sb = ensureSupabaseClient()
  if (!sb) return false
  const { error } = await sb
    .from('app_settings')
    .upsert({ key: STATUS_SETTINGS_KEY, value: list, updated_at: new Date().toISOString() }, { onConflict: 'key' })
  if (error) {
    if (!isMissingTableError(error)) console.warn('saveCustomStatusList:', error.message)
    return false
  }
  return true
}

// ─── Generic app setting (JSON by key, in app_settings) ─────────────────────

export async function fetchAppSetting<T>(key: string): Promise<T | null> {
  const sb = ensureSupabaseClient()
  if (!sb) return null
  const { data, error } = await sb.from('app_settings').select('value').eq('key', key).maybeSingle()
  if (error) {
    if (!isMissingTableError(error)) console.warn(`fetchAppSetting(${key}):`, error.message)
    return null
  }
  return (data?.value ?? null) as T | null
}

export async function saveAppSetting(key: string, value: unknown): Promise<boolean> {
  const sb = ensureSupabaseClient()
  if (!sb) return false
  const { error } = await sb
    .from('app_settings')
    .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' })
  if (error) {
    if (!isMissingTableError(error)) console.warn(`saveAppSetting(${key}):`, error.message)
    return false
  }
  return true
}
