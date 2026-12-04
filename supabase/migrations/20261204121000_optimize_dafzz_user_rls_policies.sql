drop policy if exists "Users manage their own DAFZZ config" on public.dafzz_user_configs;
create policy "Users manage their own DAFZZ config"
  on public.dafzz_user_configs for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "Users manage their own DAFZZ sessions" on public.dafzz_platform_sessions;
create policy "Users manage their own DAFZZ sessions"
  on public.dafzz_platform_sessions for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "Users read their own DAFZZ activity" on public.dafzz_activity_logs;
create policy "Users read their own DAFZZ activity"
  on public.dafzz_activity_logs for select to authenticated
  using (user_id = (select auth.uid()));
