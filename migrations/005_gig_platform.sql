alter table gigs add column platform text not null default 'x' check (platform in ('x','instagram','youtube','tiktok'));
update gigs set platform = 'instagram' where id = 'gig_demo_002';
update gigs set platform = 'youtube' where id in ('gig_demo_003', 'gig_demo_005');
update gigs set platform = 'tiktok' where id = 'gig_demo_004';
