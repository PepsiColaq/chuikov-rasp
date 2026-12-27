-- Anonymous aggregate usage by latest selected timetable group.
-- Reuses the existing daily browser counter; no person/account data is collected.
BEGIN;
ALTER TABLE public.site_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.site_visits FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rasp_track_visit(p_visitor_id text, p_group_id text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO pg_catalog, public
AS $$
DECLARE
  vid text := left(trim(coalesce(p_visitor_id, '')), 64);
  gid text;
BEGIN
  IF length(vid) < 8 OR vid !~ '^[a-zA-Z0-9_-]+$' THEN RETURN; END IF;
  SELECT id INTO gid FROM public.groups
  WHERE id = p_group_id AND active;
  INSERT INTO public.site_visits(day,visitor_id,hits,last_seen,group_id)
  VALUES (current_date,vid,1,now(),gid)
  ON CONFLICT (day,visitor_id) DO UPDATE
    SET hits=site_visits.hits+1, last_seen=now(),
        group_id=coalesce(EXCLUDED.group_id,site_visits.group_id);
END $$;

-- Selection changes update the daily group, without counting another visit.
-- A tab left open across midnight can create its first visit of the new day.
CREATE OR REPLACE FUNCTION public.rasp_track_group_selection(p_visitor_id text,p_group_id text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO pg_catalog, public
AS $$
DECLARE
  vid text := left(trim(coalesce(p_visitor_id,'')),64);
  gid text;
BEGIN
  IF length(vid)<8 OR vid !~ '^[a-zA-Z0-9_-]+$' THEN RETURN; END IF;
  SELECT id INTO gid FROM public.groups WHERE id=p_group_id AND active;
  IF gid IS NULL THEN RETURN; END IF;
  INSERT INTO public.site_visits(day,visitor_id,hits,last_seen,group_id)
  VALUES(current_date,vid,1,now(),gid)
  ON CONFLICT(day,visitor_id) DO UPDATE
    SET group_id=EXCLUDED.group_id,last_seen=now();
END $$;

CREATE OR REPLACE FUNCTION public.rasp_site_stats(p_token text)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO pg_catalog, public
AS $$
DECLARE
  v_today_u bigint;
  v_today_h bigint;
  v_yday_u bigint;
  v_d7_u bigint;
  v_d30_u bigint;
  v_group_usage json;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.sessions
    WHERE token=p_token AND role='admin' AND expires_at>now()
  ) THEN RAISE EXCEPTION 'Нужен вход админа'; END IF;

  SELECT count(*),coalesce(sum(hits),0) INTO v_today_u,v_today_h
  FROM public.site_visits WHERE day=current_date;
  SELECT count(*) INTO v_yday_u FROM public.site_visits WHERE day=current_date-1;
  SELECT count(DISTINCT visitor_id) INTO v_d7_u FROM public.site_visits
    WHERE day BETWEEN current_date-6 AND current_date;
  SELECT count(DISTINCT visitor_id) INTO v_d30_u FROM public.site_visits
    WHERE day BETWEEN current_date-29 AND current_date;

  -- Each browser is counted once per period in its last selected group.
  -- No raw visitor IDs, accounts, contact details or timestamps leave this RPC.
  WITH periods(span, n) AS (VALUES ('today',0),('last7',6),('last30',29)),
  latest AS (
    SELECT DISTINCT ON (p.span,v.visitor_id) p.span,v.group_id
    FROM periods p JOIN public.site_visits v
      ON v.day BETWEEN current_date-p.n AND current_date
    ORDER BY p.span,v.visitor_id,v.last_seen DESC,v.day DESC
  ),
  counts AS (
    SELECT g.id AS group_id,g.name AS group_name,
      count(*) FILTER(WHERE l.span='today') AS today_unique,
      count(*) FILTER(WHERE l.span='last7') AS last7_unique,
      count(*) FILTER(WHERE l.span='last30') AS last30_unique
    FROM latest l LEFT JOIN public.groups g ON g.id=l.group_id AND g.active
    GROUP BY g.id,g.name
  )
  SELECT coalesce(json_agg(json_build_object(
    'groupId',group_id,
    'groupName',coalesce(group_name,'Без выбранной группы'),
    'todayUnique',today_unique,
    'last7Unique',last7_unique,
    'last30Unique',last30_unique
  ) ORDER BY today_unique DESC,last7_unique DESC,last30_unique DESC,group_name NULLS LAST),'[]'::json)
  INTO v_group_usage FROM counts;

  RETURN json_build_object(
    'todayUnique',v_today_u,
    'todayHits',v_today_h,
    'yesterdayUnique',v_yday_u,
    'last7Unique',v_d7_u,
    'last30Unique',v_d30_u,
    'groupUsage',v_group_usage
  );
END $$;

REVOKE ALL ON FUNCTION public.rasp_track_visit(text,text),public.rasp_track_group_selection(text,text),public.rasp_site_stats(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rasp_track_visit(text,text),public.rasp_track_group_selection(text,text),public.rasp_site_stats(text) TO anon,authenticated;
COMMIT;
