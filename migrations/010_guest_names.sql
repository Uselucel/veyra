-- Guest names: subnames of veyra.eth minted ahead, one per visitor. Payout key never stored; only the
-- ENSIP-28 consent it signed once, so a retried mint can finish without making a second account.
create table guest_names (
  name            text primary key,
  label           text not null,
  status          text not null check (status in ('minting', 'ready', 'claimed', 'failed')),
  minted_for      text not null default 'pool' check (minted_for in ('pool', 'visitor')),
  seed            text not null,
  hedera_account  text,
  evm             text,
  consent_expires bigint,
  consent_sig     text,
  register_tx     text,
  records_tx      text,
  steps           jsonb not null default '[]',
  error           text,
  attempts        integer not null default 0,
  created_at      timestamptz not null default now(),
  ready_at        timestamptz,
  claimed_at      timestamptz
);
create index guest_names_status on guest_names (status, ready_at);
