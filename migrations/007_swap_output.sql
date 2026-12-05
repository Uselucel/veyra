-- A SaucerSwap payout records what the creator received: the token bought and how much of it.
alter table payouts add column out_token_id text;
alter table payouts add column out_amount_minor numeric(30,0);
