-- Pool gigs already paid move to Completed with their run, as runs.ts now does on payment.
update gigs g set state = 'completed', stage = null, run_id = p.run_id
  from payouts p
 where p.campaign_id = g.campaign_id and p.status in ('paid','queued') and g.id like 'gig_pool_%' and g.state <> 'completed';
