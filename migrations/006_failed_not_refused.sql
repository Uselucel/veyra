-- Our own endpoint answering 404 (before it was deployed, 3 Dec) and the agent's wallet running short were
-- plumbing failures, not the agent turning something down. The HCS trail keeps what it said at the time;
-- here they move to kind 'failed' so the refusals list shows only real refusals.
update decisions set kind = 'failed'
 where kind = 'refused'
   and (summary like 'The result endpoint answered %' or summary like 'Could not reach the endpoint%' or summary like '%does not hold enough USDC%');
update runs set status = 'failed'
 where status = 'refused'
   and (error_message like 'The result endpoint answered %' or error_message like 'Could not reach the endpoint%' or error_message like '%does not hold enough USDC%');
