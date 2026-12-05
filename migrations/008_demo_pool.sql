-- The demo pool replaces the paid open gig: gig_demo_002 was settled on 4 Dec (run_5fd06b15d445), so Settle on it
-- only replayed. Its run and payout stay; only the card goes. gig_demo_001 stays as the one paid gig, so the replay
-- can still be shown on purpose. New gigs come from `node seed-pool.mjs`, not from migrations.
delete from gigs where id = 'gig_demo_002' and run_id is null;
