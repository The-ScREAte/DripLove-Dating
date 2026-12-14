-- Matching: the age rule works both ways in the shared eligibility filter (deck, Circle, Drip Pick, cache). Idempotent.
-- ROLLBACK: re-apply deck_eligible from 20261214300000_matching_fix_drip_circle_locks.sql.

create or replace function public.deck_eligible(
  p_viewer uuid, p_ids uuid[] default null,
  p_lat double precision default null, p_lon double precision default null, p_radius_km double precision default null,
  p_archived boolean default false)
returns table (candidate_id uuid, distance_km double precision, last_active timestamptz)
language plpgsql stable security definer set search_path = '' as
$$
declare
  v public.profiles%rowtype;
  v_codes text[];
  v_home text;
  v_genders text[];
  v_gender text;
  v_min int;
  v_max int;
  v_r double precision;
  v_lat double precision;
  v_lon double precision;
  v_ex uuid[];
  v_cut timestamptz;
begin
  select * into v from public.profiles where id = p_viewer;
  if not found then return; end if;

  v_codes := coalesce(public.entitled_country_codes(p_viewer), '{}'::text[]);
  if cardinality(v_codes) = 0 then return; end if;            -- fail closed: no country, nobody
  v_home := v_codes[1];                                        -- entitled_country_codes lists the home country first

  v_genders := case lower(btrim(coalesce(v.preference, 'everyone')))
                 when 'male' then array['male'] when 'female' then array['female'] else array['male', 'female', 'other'] end;
  v_gender := lower(btrim(coalesce(v.gender, '')));
  v_min := coalesce(nullif(v.min_age, 0), 18);
  v_max := coalesce(nullif(v.max_age, 0), 99);
  v_r := coalesce(p_radius_km, v.max_distance::double precision, v.distance_preference::double precision, 50);
  if v_r <= 0 then v_r := 50; end if;
  v_r := least(v_r, 5000);                                     -- same ceiling free and premium have in the app
  v_lat := coalesce(p_lat, v.latitude::double precision);
  v_lon := coalesce(p_lon, v.longitude::double precision);
  v_cut := now() - make_interval(days => coalesce((public.deck_cfg('deck') ->> 'active_days')::int, 14));

  -- people held in Circle's rows are left to Circle, EXCEPT the viewer's open Drip Pick partner (shown on card 1); every other rule still applies
  v_ex := public.queue_hidden_ids(p_viewer)
          || coalesce((select array_agg(x) from public.circle_row_batches b, unnest(b.profile_ids) x
                       where b.user_id = p_viewer
                         and x is distinct from (select case when dp.member_a = p_viewer then dp.member_b else dp.member_a end
                                                 from public.drip_picks dp
                                                 where dp.expires_at > now()
                                                   and ((dp.member_a = p_viewer or dp.member_b = p_viewer) and dp.outcome = 'open'
                                                        or (dp.outcome = 'liked_by_a' and dp.member_b = p_viewer)
                                                        or (dp.outcome = 'liked_by_b' and dp.member_a = p_viewer))
                                                 order by dp.created_at desc limit 1)), '{}'::uuid[]);

  return query
  select o.id, o.dist, o.la
  from (
    select m.id, m.dist,
           case when p_archived then null else
             coalesce(greatest(m.last_login_at, m.last_app_open_at,
                               (select max(l.created_at) from public.likes l where l.liker_id = m.id),
                               (select max(ps.passed_at) from public.passes ps where ps.passer_id = m.id),
                               (select max(ch.created_at) from public.chats ch where ch.sender_id = m.id)),
                      m.created_at) end as la
    from (
      select c.id, c.last_login_at, c.last_app_open_at, c.created_at,
             public.deck_distance_km(v_lat, v_lon, c.latitude::double precision, c.longitude::double precision) as dist,
             upper(btrim(c.country_code)) as cc
      from public.profiles c
      where c.id <> p_viewer
        and (p_ids is null or c.id in (select unnest(p_ids)))
        and c.account_status = 'active' and c.is_admin = false and c.is_archived = p_archived
        and upper(btrim(c.country_code)) = any (v_codes)
        and c.gender = any (v_genders)
        and c.date_of_birth is not null
        and extract(year from age(current_date, c.date_of_birth)) between v_min and v_max
        -- the age rule works both ways: the viewer must also be inside the candidate's own age range
        and (v.date_of_birth is null
             or extract(year from age(current_date, v.date_of_birth)) between coalesce(nullif(c.min_age, 0), 18) and coalesce(nullif(c.max_age, 0), 99))
        and ( coalesce(nullif(lower(btrim(c.preference)), ''), 'everyone') in ('everyone', 'both')
              or v_gender = '' or lower(btrim(c.preference)) = v_gender )
        and not exists (select 1 from unnest(v_ex) e where e = c.id)
    ) m
    -- distance applies to the home country only; people without coordinates (either side) pass, as in the app
    where m.cc <> v_home or m.dist is null or m.dist <= v_r
  ) o
  where p_archived or o.la >= v_cut;
end;
$$;
