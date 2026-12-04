-- Demo gigs everyone sees. Fixed ids, so a rerun or redeploy never duplicates them.
-- Views, rate and share here are what the screen shows; a payout always uses the signed result.

create table gigs (
  id              text primary key,
  campaign_id     text not null unique,
  creator_ens     text not null,
  brand           text not null,
  title           text not null,
  state           text not null check (state in ('active','open','completed')),
  stage           text check (stage in ('ready','collecting')),
  verified_views  bigint not null default 0,
  rate_minor      bigint not null,
  share_bps       integer not null,
  closes          text,
  post            jsonb,
  run_id          text references runs(id),
  sort            integer not null
);

insert into gigs (id, campaign_id, creator_ens, brand, title, state, stage, verified_views, rate_minor, share_bps, closes, post, sort) values
  ('gig_demo_001', 'cmp_demo_001', 'enzo.eth', 'ETHGlobal', 'ETHGlobal post', 'active', null, 37530, 2500000, 7000, null,
   '{"platform":"x","account":"ETHGlobal","handle":"@ETHGlobal","date":"7 Nov","text":"THE RESULTS ARE IN. 1,402 hackers.","url":"https://x.com/ETHGlobal/status/2119051995428577790","likes":352,"reposts":38}', 1),
  ('gig_demo_002', 'cmp_demo_002', 'enzo.eth', 'Kelo Wear', 'December drop', 'open', 'ready', 4120, 2000000, 7000, 'closed Tue', null, 2),
  ('gig_demo_003', 'cmp_demo_003', 'enzo.eth', 'Abeni Studio', 'Holiday sessions', 'open', 'collecting', 1310, 3000000, 7000, 'closes Sun', null, 3),
  ('gig_demo_004', 'cmp_demo_004', 'enzo.eth', 'Sunday Pages', 'Book club launch', 'completed', null, 1840, 1500000, 7000, 'closed 28 Nov', null, 4),
  ('gig_demo_005', 'cmp_demo_005', 'enzo.eth', 'Ama Water', 'Hydration week', 'completed', null, 2600, 2000000, 7000, 'closed 1 Dec', null, 5)
on conflict (id) do nothing;
