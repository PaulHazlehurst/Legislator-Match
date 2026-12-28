-- ============================================================================
-- READ ACCESS FOR THE WEB APP (public read of legislative data, writes locked)
--
-- The site's anon key is public. This lets it READ the legislative tables and
-- nothing else. All writes go through the Vercel functions and the ingest
-- scripts, which use the service-role key and bypass RLS.
--
-- Applied to production 2026-12-28 (migration lock_public_tables_read_only).
-- Safe to re-run, and to run on a fresh database after the schema exists.
-- A new table is private until you add it to `readable`.
-- ============================================================================
do $$
declare
  t text;
  readable text[] := array['states','sessions','legislators','leadership_positions','committees',
    'committee_memberships','topics','subtopics','bills','sponsorships','roll_calls','votes'];
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('drop policy if exists anon_read on public.%I', t);
    if t = any(readable) then
      execute format('grant select on public.%I to anon, authenticated', t);
      execute format('create policy anon_read on public.%I for select to anon, authenticated using (true)', t);
    end if;
  end loop;
  -- views run as their owner and would sidestep RLS, so they stay private
  for t in select viewname from pg_views where schemaname = 'public' loop
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
