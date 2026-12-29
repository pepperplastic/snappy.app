-- Items: Postgres copy of the "Items" sheet tab (apps-script/items.js).
-- Run once in the Supabase SQL editor, then run pgReconcileItems() in Apps
-- Script to fill it. Reads stay on Sheets until PG_TABLES in Vercel lists
-- "items". Sheets is the source of truth.
create table if not exists items (
  id           bigint generated always as identity primary key,
  legacy_id    text not null unique,               -- ITM-00001 / INV-001
  shipment_id  bigint references shipments(id),    -- null for manual stock
  created_at   timestamptz,
  description  text,
  metal        text,
  karat        text,
  weight_g     numeric,
  est_value    numeric,
  cost         numeric,
  channel      text not null default 'unsorted',
  status       text not null default 'inspected',
  bin          text,
  lot_id       text,
  proceeds     numeric,
  proceeds_at  timestamptz,
  note         text,
  historical   boolean,                            -- melted before lots existed
  imputed      boolean                             -- proceeds is a gift's credited value
);
alter table items add column if not exists historical boolean;   -- table made before Dec 28
alter table items add column if not exists imputed boolean;      -- table made before Dec 29
create index if not exists items_shipment_id_idx on items (shipment_id);

-- Server-only, like the other tables: the service key bypasses RLS and no
-- policy means nobody else can read it.
alter table items enable row level security;
