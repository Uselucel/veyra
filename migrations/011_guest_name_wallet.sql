-- A signed-in wallet can take a pool name: the name's addr records point at that wallet, recorded here so the
-- next sign-in from the same wallet resumes the name.
alter table guest_names add column wallet text;
create unique index guest_names_wallet on guest_names (wallet) where wallet is not null;
