-- SBI Mauritius Exchange Rate Monitor: database schema.
-- Paste the whole file into Supabase > SQL Editor and press Run. Safe to run again.

create table if not exists exchange_rates (
  id              bigint generated always as identity primary key,
  bid             numeric(10,4) not null check (bid > 0),
  offer           numeric(10,4) not null check (offer > bid),
  mur_to_inr      numeric(10,4) not null check (mur_to_inr > 0),
  source          text not null check (source in ('sbi_website','manual')),
  verified        boolean generated always as (source = 'sbi_website') stored,
  recorded_at     timestamptz not null default now(),   -- first time this rate was seen
  last_seen_at    timestamptz not null default now()    -- last check that still showed it
);
create index if not exists exchange_rates_recorded_idx on exchange_rates (recorded_at desc);
create unique index if not exists exchange_rates_dedupe_idx
  on exchange_rates (source, recorded_at);

create table if not exists alert_targets (
  id          bigint generated always as identity primary key,
  rate        numeric(10,4) not null unique check (rate > 0.5 and rate < 5),
  enabled     boolean not null default true,
  armed       boolean not null default true,   -- false after firing, until the rate falls below
  created_at  timestamptz not null default now()
);
insert into alert_targets (rate) values (1.85),(1.90),(1.95),(2.00) on conflict (rate) do nothing;

create table if not exists alert_history (
  id              bigint generated always as identity primary key,
  target_rate     numeric(10,4) not null,
  triggered_rate  numeric(10,4) not null,
  rate_id         bigint not null references exchange_rates(id),
  status          text not null default 'pending'
                  check (status in ('pending','sending','sent','failed','expired')),
  attempts        int not null default 0,
  last_error      text,
  created_at      timestamptz not null default now(),
  sent_at         timestamptz
);
create index if not exists alert_history_created_idx on alert_history (created_at desc);
-- at most one unsent alert per target
create unique index if not exists alert_history_open_idx
  on alert_history (target_rate) where status in ('pending','sending','failed');

create table if not exists monitoring_logs (
  id          bigint generated always as identity primary key,
  status      text not null,
  message     text,
  created_at  timestamptz not null default now()
);
create index if not exists monitoring_logs_created_idx on monitoring_logs (created_at desc);

create table if not exists application_settings (
  key         text primary key,
  value       text not null,
  updated_at  timestamptz not null default now()
);

-- Store a rate. A new row is added only when the rate changes, or after a
-- 24 h monitoring gap (so charts never pretend the gap was observed).
create or replace function record_rate(p_bid numeric, p_offer numeric, p_rate numeric, p_source text)
returns json language plpgsql as $$
declare
  last exchange_rates%rowtype;
  prev numeric;
  new_id bigint;
begin
  perform pg_advisory_xact_lock(724001);
  select * into last from exchange_rates where source = p_source order by recorded_at desc limit 1;
  if found and last.bid = p_bid and last.offer = p_offer
     and last.last_seen_at > now() - interval '24 hours' then
    update exchange_rates set last_seen_at = now() where id = last.id;
    select mur_to_inr into prev from exchange_rates
      where source = p_source and id <> last.id order by recorded_at desc limit 1;
    return json_build_object('id', last.id, 'changed', false, 'previous_rate', prev);
  end if;
  insert into exchange_rates (bid, offer, mur_to_inr, source)
    values (p_bid, p_offer, p_rate, p_source) returning id into new_id;
  return json_build_object('id', new_id, 'changed', true, 'previous_rate', last.mur_to_inr);
end $$;

-- Fire armed targets that are reached; re-arm targets the rate has fallen below.
create or replace function evaluate_targets(p_rate_id bigint, p_rate numeric)
returns int language plpgsql as $$
declare
  t alert_targets%rowtype;
  fired int := 0;
begin
  perform pg_advisory_xact_lock(724002);
  update alert_history set status = 'expired'
    where status in ('pending','failed','sending') and target_rate > p_rate;
  update alert_targets set armed = true where not armed and rate > p_rate;
  for t in select * from alert_targets where enabled and armed and rate <= p_rate order by rate loop
    insert into alert_history (target_rate, triggered_rate, rate_id)
      values (t.rate, p_rate, p_rate_id) on conflict do nothing;
    update alert_targets set armed = false where id = t.id;
    fired := fired + 1;
  end loop;
  return fired;
end $$;

-- Take the alerts that need emailing. Stops after 20 attempts.
create or replace function claim_alerts(p_rate numeric)
returns setof alert_history language sql as $$
  update alert_history h set status = 'sending', attempts = attempts + 1
  where h.status in ('pending','failed','sending') and h.attempts < 20 and h.target_rate <= p_rate
    and exists (select 1 from alert_targets t where t.rate = h.target_rate and t.enabled)
  returning h.*;
$$;

create or replace function finish_alerts(p_ids bigint[], p_ok boolean, p_error text)
returns void language sql as $$
  update alert_history
     set status = case when p_ok then 'sent' else 'failed' end,
         sent_at = case when p_ok then now() end,
         last_error = p_error
   where id = any(p_ids);
$$;

-- Lease lock so two runs never overlap. It expires by itself if a run crashes.
create or replace function acquire_lock(p_owner text, p_seconds int)
returns boolean language plpgsql as $$
declare got int;
begin
  insert into application_settings (key, value) values ('monitor_lock', p_owner)
  on conflict (key) do update set value = excluded.value, updated_at = now()
    where application_settings.updated_at < now() - make_interval(secs => p_seconds)
       or application_settings.value = '';
  get diagnostics got = row_count;
  return got > 0;
end $$;

create or replace function release_lock(p_owner text)
returns void language sql as $$
  update application_settings set value = '' where key = 'monitor_lock' and value = p_owner;
$$;

create or replace function log_run(p_status text, p_message text)
returns void language sql as $$
  insert into monitoring_logs (status, message) values (p_status, left(p_message, 500));
  delete from monitoring_logs where created_at < now() - interval '90 days';
$$;

-- Security: only the server-side secret key (service_role) may touch anything.
alter table exchange_rates       enable row level security;
alter table alert_targets        enable row level security;
alter table alert_history        enable row level security;
alter table monitoring_logs      enable row level security;
alter table application_settings enable row level security;

revoke all on exchange_rates, alert_targets, alert_history, monitoring_logs, application_settings
  from anon, authenticated;
grant usage on schema public to service_role;
grant select, insert, update, delete on
  exchange_rates, alert_targets, alert_history, monitoring_logs, application_settings to service_role;
grant usage, select on all sequences in schema public to service_role;

revoke execute on function record_rate(numeric,numeric,numeric,text), evaluate_targets(bigint,numeric),
  claim_alerts(numeric), finish_alerts(bigint[],boolean,text), acquire_lock(text,int),
  release_lock(text), log_run(text,text) from public, anon, authenticated;
grant execute on function record_rate(numeric,numeric,numeric,text), evaluate_targets(bigint,numeric),
  claim_alerts(numeric), finish_alerts(bigint[],boolean,text), acquire_lock(text,int),
  release_lock(text), log_run(text,text) to service_role;
