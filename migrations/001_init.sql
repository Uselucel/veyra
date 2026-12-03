-- Veyra's own store (PRD 4.1, addendum 5). No link to Lucel's database:
-- Lucel's campaign id is an opaque string, nothing more.
-- Portable to PostgreSQL 10: no extensions, ids come from the app.

create table runs (
  id               text primary key,
  idempotency_key  text not null,
  campaign_id      text not null,
  creator_ens      text not null,
  status           text not null check (status in ('running','paid','queued','stopped','refused','replayed','failed')),
  route            text,
  amount_minor     numeric(30,0),
  error_code       text,
  error_message    text,
  decided_by       text,
  steps            jsonb not null default '[]',
  created_at       timestamptz not null default now(),
  finished_at      timestamptz
);
create index runs_created_idx on runs (created_at desc);
create index runs_key_idx on runs (idempotency_key);

-- One row per idempotency key: the store, not the agent loop, makes a second payment impossible.
create table payouts (
  idempotency_key  text primary key,
  run_id           text not null references runs(id),
  campaign_id      text not null,
  creator_ens      text not null,
  recipient        text not null,
  amount_minor     numeric(30,0) not null check (amount_minor > 0),
  token_id         text not null,
  route            text not null,
  status           text not null check (status in ('paying','paid','queued','stopped','failed')),
  release_at       timestamptz,
  stopped_at       timestamptz,
  transfer_tx      text,
  swap_tx          text,
  receipt_topic    text,
  receipt_seq      bigint,
  views            bigint not null,
  rate_minor       bigint not null,
  share_bps        integer not null,
  result           jsonb not null,
  created_at       timestamptz not null default now(),
  paid_at          timestamptz
);
create index payouts_status_idx on payouts (status, release_at);
create index payouts_paid_idx on payouts (paid_at);

-- Every decision, mirrored from the HCS trail.
create table decisions (
  id          bigserial primary key,
  run_id      text not null references runs(id),
  kind        text not null,
  summary     text not null,
  detail      jsonb not null default '{}',
  hcs_seq     bigint,
  created_at  timestamptz not null default now()
);
create index decisions_run_idx on decisions (run_id, id);

-- x402 reads the agent paid for, for the separate read ceiling.
create table reads (
  id            bigserial primary key,
  run_id        text references runs(id),
  url           text not null,
  amount_minor  numeric(30,0) not null,
  transaction   text,
  created_at    timestamptz not null default now()
);
create index reads_created_idx on reads (created_at);
