-- Apply after update_reports.sql and review_session_renewal.sql. No reset.
begin;

-- A handoff is exchanged once. Neither the source token, the code nor the
-- preview cookie is stored here. A new tab has its own id and cookie path.
create table if not exists public.dashboard_previews (
  id uuid primary key default gen_random_uuid(),
  environment_id uuid not null,
  project_id uuid not null,
  foreign key (environment_id,project_id) references public.environments(id,project_id) on delete cascade,
  extension_id uuid references public.extension_sessions(id) on delete cascade,
  widget_hash text references public.widget_sessions(token_hash) on delete cascade,
  check (num_nonnulls(extension_id,widget_hash)=1),
  code_hash text unique,
  token_hash text unique,
  check (num_nonnulls(code_hash,token_hash)=1),
  expires_at timestamptz not null default now()+interval '60 seconds'
);
create index if not exists dashboard_previews_expiry on public.dashboard_previews(expires_at);
alter table public.dashboard_previews enable row level security;
revoke all on public.dashboard_previews from public,anon,authenticated;

create or replace function public.create_preview_handoff(secret text, target uuid, request_origin text, code_hash text)
returns void language plpgsql security definer set search_path='' as $$
declare parent_hash text; connection_id uuid; widget text; a jsonb;
begin
  if secret is null or secret !~ '^[0-9a-f]{64}$' or code_hash is null or code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid handoff' using errcode='42501';
  end if;
  parent_hash := encode(sha256(convert_to(secret,'UTF8')),'hex');
  if request_origin is null then
    select s.id into connection_id from public.extension_sessions s where s.token_hash=parent_hash
      and s.expires_at>now() and s.revoked_at is null;
    if connection_id is null or exists(select 1 from public.widget_sessions w where w.token_hash=parent_hash) then
      raise exception 'Invalid extension session' using errcode='42501';
    end if;
  else
    if public.widget_authorize(secret,request_origin) is distinct from target then
      raise exception 'Invalid widget session' using errcode='42501';
    end if;
    widget := parent_hash;
  end if;
  a := public.report_actor(secret,target);
  perform public.require_reviewer_name(secret,target);
  delete from public.dashboard_previews where expires_at<=now();
  insert into public.dashboard_previews(environment_id,project_id,extension_id,widget_hash,code_hash)
    values(target,(a->>'projectId')::uuid,connection_id,widget,code_hash);
end;
$$;

-- Recheck the live parent on every read and write, including file requests.
create or replace function public.preview_actor(secret text, target uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  select jsonb_build_object('preview',true,'projectId',e.project_id,'origin',e.origin,
    'userId',s.user_id,'guestId',g.id,'manager',s.user_id is not null or w.token_hash is not null)
    into result
  from public.dashboard_previews d
  join public.environments e on e.id=d.environment_id and e.project_id=d.project_id
  left join public.extension_sessions s on s.id=d.extension_id and s.revoked_at is null and s.expires_at>now()
  left join auth.users u on u.id=s.user_id and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false)
  left join public.widget_sessions w on w.token_hash=d.widget_hash and w.environment_id=e.id and w.expires_at>now()
    and (w.origin=e.origin or w.origin ~ '^https?://localhost(:[0-9]{1,5})?$')
  left join public.environment_widgets config on config.environment_id=w.environment_id and config.enabled
  left join public.guest_sessions g on g.id=coalesce(s.guest_session_id,w.guest_session_id)
    and g.project_id=e.project_id and g.display_name is not null
  left join public.guest_invites i on i.id=g.invite_id and i.project_id=e.project_id and i.revoked_at is null
  where d.environment_id=target and d.expires_at>now()
    and d.token_hash=encode(sha256(convert_to(secret,'UTF8')),'hex')
    and (u.id is not null or (i.id is not null and (s.id is not null or config.enabled)));
  if result is null then raise exception 'Preview unavailable' using errcode='42501'; end if;
  return result;
end;
$$;

create or replace function public.redeem_preview_handoff(code text, session_secret text)
returns uuid language plpgsql security definer set search_path='' as $$
declare tab public.dashboard_previews;
begin
  if session_secret is null or session_secret !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid preview token' using errcode='42501';
  end if;
  update public.dashboard_previews d set code_hash=null, expires_at=now()+interval '1 day',
    token_hash=encode(sha256(convert_to('preview:'||d.id::text||':'||session_secret,'UTF8')),'hex')
  where d.code_hash=encode(sha256(convert_to(code,'UTF8')),'hex') and d.expires_at>now()
  returning * into tab;
  if tab.id is null then raise exception 'Invalid handoff' using errcode='42501'; end if;
  perform public.preview_actor('preview:'||tab.id::text||':'||session_secret,tab.environment_id);
  return tab.id;
end;
$$;

create or replace function public.preview_context(secret text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare target uuid; result jsonb;
begin
  select environment_id into target from public.dashboard_previews
    where token_hash=encode(sha256(convert_to(secret,'UTF8')),'hex');
  perform public.preview_actor(secret,target);
  -- Only authors and editors of reports in this environment belong in its filter.
  with people as (
    select author_id uid,guest_session_id gid from public.issues where environment_id=target
    union select updated_by,updated_guest_session_id from public.issues where environment_id=target
  ), participants as (
    select 'user:'||u.id as key,'developer' as kind,u.email as name from people join auth.users u on u.id=people.uid
    union all
    select 'guest:'||g.id,'guest',g.display_name from people join public.guest_sessions g on g.id=people.gid where g.display_name is not null
  )
  select jsonb_build_object('projectId',p.id,'projectName',p.name,
    'environment',jsonb_build_object('id',e.id,'name',e.name,'origin',e.origin),
    'participants',coalesce((select jsonb_agg(to_jsonb(t) order by t.name,t.key) from participants t),'[]'::jsonb))
  into result from public.environments e join public.projects p on p.id=e.project_id where e.id=target;
  return result;
end;
$$;

revoke all on function public.preview_actor(text,uuid),public.create_preview_handoff(text,uuid,text,text),
  public.redeem_preview_handoff(text,text),public.preview_context(text) from public,anon,authenticated;
grant execute on function public.create_preview_handoff(text,uuid,text,text),
  public.redeem_preview_handoff(text,text),public.preview_context(text) to anon,authenticated;

create or replace function public.report_actor(secret text, target uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare e public.environments; s public.extension_sessions; actor uuid; guest uuid; allowed boolean; manager boolean;
begin
  select * into e from public.environments where id = target;
  if e.id is null then raise exception 'Environment unavailable' using errcode='42501'; end if;
  if secret is null then
    actor := auth.uid();
    allowed := actor is not null and public.can_read_project(e.project_id);
    manager := public.can_manage_project(e.project_id);
  elsif starts_with(secret,'preview:') then
    return public.preview_actor(secret,target);
  elsif exists(select 1 from public.widget_sessions where token_hash=encode(sha256(convert_to(secret,'UTF8')),'hex')) then
    select origin into e.origin from public.widget_sessions where token_hash=encode(sha256(convert_to(secret,'UTF8')),'hex') and environment_id=target;
    perform public.widget_authorize(secret,e.origin);
    select guest_session_id into guest from public.widget_sessions where token_hash=encode(sha256(convert_to(secret,'UTF8')),'hex') and environment_id=target;
    allowed := guest is not null;
    manager := allowed;
  else
    perform public.extension_context(secret);
    select * into s from public.extension_sessions where token_hash=encode(sha256(convert_to(secret,'UTF8')),'hex');
    actor := s.user_id; guest := s.guest_session_id;
    allowed := (actor is not null and exists(select 1 from auth.users u where u.id=actor and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false)))
      or exists(select 1 from public.guest_sessions g where g.id=guest and g.project_id=e.project_id);
    manager := actor is not null and allowed;
  end if;
  if not coalesce(allowed,false) then raise exception 'Not authorized' using errcode='42501'; end if;
  return jsonb_build_object('projectId',e.project_id,'userId',actor,'guestId',guest,'manager',coalesce(manager,false),'origin',e.origin);
end;
$$;

create or replace function public.report_operation(secret text, target uuid, operation text, payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare field_name text; anchor jsonb; dimensions jsonb; scroll_position jsonb; a jsonb; report public.issues; result jsonb; actor uuid; guest uuid; manager boolean; editable boolean; report_id uuid; text_body text; comment_uuid uuid; attachment_ids uuid[]; paths jsonb; screenshot_file text; screenshot_files text[];
begin
  a := public.report_actor(secret,target); actor := (a->>'userId')::uuid; guest := (a->>'guestId')::uuid; manager := (a->>'manager')::boolean;
  if a ? 'preview' and (operation is null or operation not in ('thread','edit','reply','status','priority')) then
    raise exception 'Operation unavailable in preview' using errcode='42501';
  end if;
  if operation is null or operation not in ('list','thread') then perform public.require_reviewer_name(secret,target); end if;
  if operation='list' then
    select coalesce(jsonb_agg(row_data order by row_data->>'created_at' desc),'[]'::jsonb) into result from (
      select to_jsonb(i) || jsonb_build_object('authorName',coalesce(g.display_name,u.email,'Utente'),
        'authorKey',case when i.author_id is not null then 'user:'||i.author_id::text else 'guest:'||i.guest_session_id::text end,
        'updatedByName',coalesce(ug.display_name,uu.email),
        'updatedByKey',case when i.updated_by is not null then 'user:'||i.updated_by::text when i.updated_guest_session_id is not null then 'guest:'||i.updated_guest_session_id::text end,
        'canEdit',manager or (actor is not null and i.author_id=actor), 'canChangeStatus',actor is not null or guest is not null,
        'commentCount',(select count(*) from public.comments c where c.issue_id=i.id)) row_data
      from public.issues i left join public.guest_sessions g on g.id=i.guest_session_id left join auth.users u on u.id=i.author_id
      left join public.guest_sessions ug on ug.id=i.updated_guest_session_id left join auth.users uu on uu.id=i.updated_by
      where i.environment_id=target and (not(payload ? 'pagePath') or i.page_path=payload->>'pagePath')
    ) rows;
    return result;
  end if;
  if operation='create' then
    if payload ? 'priority' and (payload->>'priority' is null or payload->>'priority' not in ('low','medium','high')) then raise exception 'Invalid priority' using errcode='22023'; end if;
    text_body := trim(payload->>'body');
    if text_body is null or char_length(text_body) not between 1 and 10000 or jsonb_typeof(payload->'context') <> 'object'
      or jsonb_typeof(payload->'context'->'anchor') is distinct from 'object' or coalesce(payload->'context'->'anchor'->>'kind','') not in ('pin','element','page')
      or ((payload->'context'->'anchor'->>'kind') <> 'page' and (jsonb_typeof(payload->'context'->'viewport') is distinct from 'object' or jsonb_typeof(payload->'context'->'scroll') is distinct from 'object'))
      or (payload->'context' ? 'viewport' and jsonb_typeof(payload->'context'->'viewport') is distinct from 'object')
      or (payload->'context' ? 'scroll' and jsonb_typeof(payload->'context'->'scroll') is distinct from 'object')
      or char_length(coalesce(payload->'context'->>'url','')) not between 1 and 8192 or char_length(coalesce(payload->'context'->>'pagePath','')) > 8192
      or (payload->'context'->>'origin') is distinct from (a->>'origin') or coalesce(payload->'context'->>'pagePath','')='' then
      raise exception 'Invalid report' using errcode='22023'; end if;
    anchor := payload->'context'->'anchor'; dimensions := payload->'context'->'viewport'; scroll_position := payload->'context'->'scroll';
    if left(payload->'context'->>'url',length(a->>'origin')+1) is distinct from (a->>'origin')||'/' then raise exception 'Invalid URL' using errcode='22023'; end if;
    if anchor->>'kind'='element' then
      if char_length(coalesce(anchor->>'selector','')) not between 1 and 4096 then raise exception 'Invalid selector' using errcode='22023'; end if;
      foreach field_name in array array['offsetX','offsetY'] loop
        if jsonb_typeof(anchor->field_name) is distinct from 'number' then raise exception 'Invalid offset' using errcode='22023'; end if;
        if (anchor->>field_name)::numeric not between 0 and 1 then raise exception 'Invalid offset' using errcode='22023'; end if;
      end loop;
    elsif anchor->>'kind'='pin' then
      foreach field_name in array array['documentX','documentY'] loop
        if jsonb_typeof(anchor->field_name) is distinct from 'number' then raise exception 'Invalid pin' using errcode='22023'; end if;
        if (anchor->>field_name)::numeric not between 0 and 10000000 then raise exception 'Invalid pin' using errcode='22023'; end if;
      end loop;
    end if;
    if dimensions is not null then
      foreach field_name in array array['width','height','devicePixelRatio'] loop
        if jsonb_typeof(dimensions->field_name) is distinct from 'number' then raise exception 'Invalid viewport' using errcode='22023'; end if;
        if (dimensions->>field_name)::numeric <= 0 or (dimensions->>field_name)::numeric > 10000000 then raise exception 'Invalid viewport' using errcode='22023'; end if;
      end loop;
    end if;
    if scroll_position is not null then
      foreach field_name in array array['x','y'] loop
        if jsonb_typeof(scroll_position->field_name) is distinct from 'number' then raise exception 'Invalid scroll' using errcode='22023'; end if;
        if (scroll_position->>field_name)::numeric not between 0 and 10000000 then raise exception 'Invalid scroll' using errcode='22023'; end if;
      end loop;
    end if;
    report_id := coalesce((payload->>'id')::uuid,gen_random_uuid());
    insert into public.issues(id,project_id,environment_id,page_path,body,author_id,guest_session_id,context,priority)
    values (report_id,(a->>'projectId')::uuid,target,payload->'context'->>'pagePath',text_body,actor,guest,payload->'context',coalesce(payload->>'priority','medium')) on conflict(id) do nothing returning * into report;
    if report.id is null then
      select * into report from public.issues where id=report_id;
      if report.environment_id is distinct from target or report.author_id is distinct from actor or report.guest_session_id is distinct from guest or report.body is distinct from text_body or report.context is distinct from payload->'context' or report.priority is distinct from coalesce(payload->>'priority','medium') then
        raise exception 'Report ID already used' using errcode='42501';
      end if;
    end if;
    return to_jsonb(report);
  end if;
  report_id := (payload->>'id')::uuid;
  select * into report from public.issues where id=report_id and environment_id=target for update;
  if report.id is null then raise exception 'Report unavailable' using errcode='42501'; end if;
  editable := manager or (actor is not null and report.author_id=actor);
  if operation='thread' then
    select coalesce(jsonb_agg(to_jsonb(c)||jsonb_build_object('authorName',coalesce(g.display_name,u.email,'Utente'),'attachments',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'name',f.name,'mime',f.mime,'size',f.size) order by f.created_at,f.id) from public.comment_attachments f where f.comment_id=c.id),'[]'::jsonb)) order by c.created_at),'[]'::jsonb)
    into result from public.comments c left join public.guest_sessions g on g.id=c.guest_session_id left join auth.users u on u.id=c.author_id where c.issue_id=report.id;
    return jsonb_build_object('issue',to_jsonb(report)||jsonb_build_object('attachments',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'name',f.name,'mime',f.mime,'size',f.size) order by f.created_at,f.id)
      from public.issue_attachments f where f.issue_id=report.id and f.committed and not f.removing),'[]'::jsonb)),'comments',result);
  elsif operation='reply' then
    text_body := trim(payload->>'body');
    if text_body is null or char_length(text_body) not between 1 and 10000 then raise exception 'Invalid comment' using errcode='22023'; end if;
    if payload ? 'attachments' and jsonb_typeof(payload->'attachments') is distinct from 'array' then
      raise exception 'Invalid attachments' using errcode='22023'; end if;
    select coalesce(array_agg(value::uuid),array[]::uuid[]) into attachment_ids from jsonb_array_elements_text(coalesce(payload->'attachments','[]'::jsonb));
    if cardinality(attachment_ids)>5 or cardinality(attachment_ids)<>(select count(distinct x) from unnest(attachment_ids) x) then
      raise exception 'Invalid attachments' using errcode='22023'; end if;
    comment_uuid := coalesce((payload->>'replyId')::uuid,gen_random_uuid());
    if exists(select 1 from public.comments where id=comment_uuid) then
      if not exists(select 1 from public.comments where id=comment_uuid and issue_id=report.id and body=text_body
        and author_id is not distinct from actor and guest_session_id is not distinct from guest)
        or (select count(*) from public.comment_attachments where comment_id=comment_uuid and id=any(attachment_ids))<>cardinality(attachment_ids)
        or (select count(*) from public.comment_attachments where comment_id=comment_uuid)<>cardinality(attachment_ids) then
        raise exception 'Reply ID already used' using errcode='42501'; end if;
      return to_jsonb(report);
    end if;
    if (select count(*) from public.comment_attachments f where f.id=any(attachment_ids) and f.issue_id=report.id
      and f.comment_id is null and not f.removing and f.author_id is not distinct from actor and f.guest_session_id is not distinct from guest
      and exists(select 1 from storage.objects o where o.bucket_id='attachments' and o.name=f.path
        and (o.metadata->>'size')::bigint=f.size))<>cardinality(attachment_ids) then
      raise exception 'Attachments unavailable' using errcode='42501'; end if;
    insert into public.comments(id,project_id,issue_id,body,author_id,guest_session_id) values(comment_uuid,report.project_id,report.id,text_body,actor,guest);
    update public.comment_attachments set comment_id=comment_uuid where id=any(attachment_ids);
  elsif operation='status' then
    if actor is null and guest is null then raise exception 'Not authorized' using errcode='42501'; end if;
    if payload->>'status' not in ('open','in_progress','validation','resolved') or payload->>'status' is null then raise exception 'Invalid status' using errcode='22023'; end if;
    update public.issues set status=payload->>'status', updated_at=clock_timestamp(), updated_by=actor, updated_guest_session_id=guest where id=report.id and status is distinct from payload->>'status';
  elsif operation='priority' then
    if actor is null and guest is null then raise exception 'Not authorized' using errcode='42501'; end if;
    if payload->>'priority' is null or payload->>'priority' not in ('low','medium','high') then raise exception 'Invalid priority' using errcode='22023'; end if;
    update public.issues set priority=payload->>'priority' where id=report.id;
  elsif operation='edit' then
    if not coalesce(editable,false) then raise exception 'Not authorized' using errcode='42501'; end if;
    text_body := trim(payload->>'body');
    if text_body is null or char_length(text_body) not between 1 and 10000 then raise exception 'Invalid report' using errcode='22023'; end if;
    update public.issues set body=text_body where id=report.id;
  elsif operation in ('screenshot','screenshot_prepare') then
    if not coalesce(editable,false) and not coalesce(guest is not null and report.guest_session_id=guest,false) then raise exception 'Not authorized' using errcode='42501'; end if;
    screenshot_file := case when payload ? 'screenshotId' then report.project_id::text||'/'||report.id::text||'/'||(payload->>'screenshotId')::uuid::text||'.jpg'
      else report.project_id::text||'/'||report.id::text||'.jpg' end;
    if screenshot_file is null then raise exception 'Invalid screenshot' using errcode='22023'; end if;
    screenshot_files := report.screenshot_paths;
    if report.screenshot_path is not null and not report.screenshot_path=any(screenshot_files) then screenshot_files := array_prepend(report.screenshot_path,screenshot_files); end if;
    if not screenshot_file=any(screenshot_files) and cardinality(screenshot_files)>=5 then raise exception 'Maximum 5 screenshots' using errcode='22023'; end if;
    if operation='screenshot_prepare' then return to_jsonb(report); end if;
    if payload ? 'screenshotId' and not exists(select 1 from storage.objects where bucket_id='screenshots' and name=screenshot_file
      and metadata->>'mimetype'='image/jpeg' and metadata->>'size' ~ '^[0-9]+$' and (metadata->>'size')::bigint between 1 and 2500000) then
      raise exception 'Screenshot unavailable' using errcode='42501'; end if;
    if not screenshot_file=any(screenshot_files) then screenshot_files := array_append(screenshot_files,screenshot_file); end if;
    update public.issues set screenshot_path=screenshot_files[1],screenshot_paths=screenshot_files where id=report.id;
  elsif operation='delete' then
    if not coalesce(editable,false) then raise exception 'Not authorized' using errcode='42501'; end if;
    select coalesce(jsonb_agg(path),'[]'::jsonb) into paths from (
      select path from public.comment_attachments where issue_id=report.id
      union all select path from public.issue_attachments where issue_id=report.id
    ) files;
    delete from public.issues where id=report.id;
    return to_jsonb(report)||jsonb_build_object('attachment_paths',paths);
  else raise exception 'Unknown operation' using errcode='22023'; end if;
  if operation in ('priority','edit','screenshot') then
    update public.issues set updated_at=clock_timestamp(),updated_by=actor,updated_guest_session_id=guest where id=report.id
      and (operation='screenshot' or body is distinct from report.body or status is distinct from report.status or priority is distinct from report.priority);
    select * into report from public.issues where id=report.id;
  end if;
  if operation='status' then select * into report from public.issues where id=report.id; end if;
  return to_jsonb(report);
end;
$$;

create or replace function public.report_page(secret text, target uuid, payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare a jsonb; project_scope boolean; page_size integer; page_offset integer; sort_field text; sort_direction text; result jsonb;
begin
  a := public.report_actor(secret,target);
  project_scope := coalesce((payload->>'projectScope')::boolean,false);
  if project_scope and (a ? 'preview' or a->>'userId' is null or not coalesce((a->>'manager')::boolean,false)) then raise exception 'Not authorized' using errcode='42501'; end if;
  page_size := coalesce((payload->>'limit')::integer,20);
  page_offset := coalesce((payload->>'offset')::integer,0);
  sort_field := coalesce(payload->'sort'->>'field','status');
  sort_direction := coalesce(payload->'sort'->>'direction','asc');
  if page_size not between 1 and 100 or page_offset < 0 or sort_direction not in ('asc','desc')
    or sort_field not in ('status','priority','created_at','updated_at','body','environment','authorName') then
    raise exception 'Invalid pagination' using errcode='22023'; end if;
  with scoped as materialized (
    select i.*, e.name environment_name, coalesce(g.display_name,u.email,'Utente') author_name,
      case when i.author_id is not null then 'user:'||i.author_id::text else 'guest:'||i.guest_session_id::text end author_key,
      coalesce(ug.display_name,uu.email) updated_name,
      case when i.updated_by is not null then 'user:'||i.updated_by::text when i.updated_guest_session_id is not null then 'guest:'||i.updated_guest_session_id::text end updated_key
    from public.issues i join public.environments e on e.id=i.environment_id
      left join public.guest_sessions g on g.id=i.guest_session_id left join auth.users u on u.id=i.author_id
      left join public.guest_sessions ug on ug.id=i.updated_guest_session_id left join auth.users uu on uu.id=i.updated_by
    where (case when project_scope then i.project_id=(a->>'projectId')::uuid else i.environment_id=target end)
      and (not(payload ? 'pagePath') or i.page_path=payload->>'pagePath')
      and (coalesce(jsonb_array_length(payload->'environments'),0)=0 or payload->'environments' ? i.environment_id::text)
  ), filtered as materialized (
    select *, case status when 'open' then 0 when 'in_progress' then 1 when 'validation' then 2 else 3 end status_rank,
      case priority when 'high' then 0 when 'medium' then 1 else 2 end priority_rank
    from scoped i where
      (not(payload ? 'id') or i.id=(payload->>'id')::uuid)
      and (coalesce(jsonb_array_length(payload->'statuses'),0)=0 or payload->'statuses' ? i.status)
      and (coalesce(jsonb_array_length(payload->'priorities'),0)=0 or payload->'priorities' ? i.priority)
      and (coalesce(jsonb_array_length(payload->'pages'),0)=0 or payload->'pages' ? i.page_path)
      and (coalesce(jsonb_array_length(payload->'users'),0)=0 or payload->'users' ? i.author_key or payload->'users' ? i.updated_key)
      and (coalesce(payload->>'search','')='' or position(lower(payload->>'search') in lower(i.body||' '||i.page_path||case when project_scope then '' else ' '||i.author_name end))>0)
  ), ranked as (
    select *, row_number() over(order by
      case when sort_field='status' then status_rank * case sort_direction when 'desc' then -1 else 1 end end,
      case when sort_field='priority' then priority_rank * case sort_direction when 'desc' then -1 else 1 end end,
      case when sort_field='created_at' and sort_direction='asc' then created_at end asc,
      case when sort_field='created_at' and sort_direction='desc' then created_at end desc,
      case when sort_field='updated_at' and sort_direction='asc' then updated_at end asc nulls last,
      case when sort_field='updated_at' and sort_direction='desc' then updated_at end desc nulls last,
      case when sort_direction='asc' then case sort_field when 'body' then public.report_text_sort(body) when 'authorName' then public.report_text_sort(author_name) when 'environment' then public.report_text_sort(environment_name) end end asc,
      case when sort_direction='desc' then case sort_field when 'body' then public.report_text_sort(body) when 'authorName' then public.report_text_sort(author_name) when 'environment' then public.report_text_sort(environment_name) end end desc,
      case when sort_field='environment' and sort_direction='asc' then public.report_text_sort(page_path) end asc,
      case when sort_field='environment' and sort_direction='desc' then public.report_text_sort(page_path) end desc,
      case when sort_field='status' then priority_rank end, created_at asc,id asc) position
    from filtered
  ), batch as (
    select * from ranked order by position limit page_size offset page_offset
  )
  select jsonb_build_object('total',(select count(*) from filtered),
    'projectTotal',(select count(*) from public.issues i where case when project_scope then i.project_id=(a->>'projectId')::uuid else i.environment_id=target end),
    'pages',(select coalesce(jsonb_agg(p.page_path order by p.page_path),'[]'::jsonb) from (select distinct page_path from scoped) p),
    'reports',case when coalesce((payload->>'selectionOnly')::boolean,false) then
      coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'environment_id',f.environment_id,
        'canEdit',coalesce((a->>'manager')::boolean,false) or coalesce(f.author_id=(a->>'userId')::uuid,false),
        'canChangeStatus',a->>'userId' is not null or a->>'guestId' is not null)) from filtered f),'[]'::jsonb)
      else coalesce((select jsonb_agg((to_jsonb(b)-array['environment_name','author_name','author_key','updated_name','updated_key','status_rank','priority_rank','position']) ||
      jsonb_build_object('authorName',b.author_name,'authorKey',b.author_key,'updatedByName',b.updated_name,'updatedByKey',b.updated_key,
        'canEdit',coalesce((a->>'manager')::boolean,false) or coalesce(b.author_id=(a->>'userId')::uuid,false),
        'canChangeStatus',a->>'userId' is not null or a->>'guestId' is not null,
        'commentCount',(select count(*) from public.comments c where c.issue_id=b.id)) order by b.position) from batch b),'[]'::jsonb) end) into result;
  return result;
end;
$$;

create or replace function public.report_attachment_operation(secret text, target uuid, operation text, payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a jsonb; report public.issues; item public.issue_attachments; actor uuid; guest uuid;
begin
  a := public.report_actor(secret,target); actor := (a->>'userId')::uuid; guest := (a->>'guestId')::uuid;
  if a ? 'preview' and operation is distinct from 'read' then raise exception 'Preview files are read only' using errcode='42501'; end if;
  if operation is distinct from 'read' then perform public.require_reviewer_name(secret,target); end if;
  select * into report from public.issues where id=(payload->>'issueId')::uuid and environment_id=target for update;
  if report.id is null then raise exception 'Report unavailable' using errcode='42501'; end if;
  select * into item from public.issue_attachments where id=(payload->>'id')::uuid and issue_id=report.id;
  if operation='read' then
    if item.id is null or not item.committed or item.removing then raise exception 'Attachment unavailable' using errcode='42501'; end if;
    return to_jsonb(item);
  end if;
  if not coalesce((a->>'manager')::boolean,false) and not coalesce(guest is not null and report.guest_session_id=guest,false) then
    raise exception 'Not authorized' using errcode='42501'; end if;
  if operation='reserve' then
    if char_length(coalesce(payload->>'name','')) not between 1 and 255 or payload->>'size' is null
      or (payload->>'size')::integer not between 1 and 5000000 then raise exception 'Invalid attachment' using errcode='22023'; end if;
    if item.id is not null then
      if item.author_id is distinct from actor or item.guest_session_id is distinct from guest or item.removing
        or item.name is distinct from payload->>'name' or item.size is distinct from (payload->>'size')::integer then
        raise exception 'Attachment unavailable' using errcode='42501'; end if;
      return to_jsonb(item);
    end if;
    if (select count(*) from public.issue_attachments where issue_id=report.id)>=5 then raise exception 'Maximum 5 attachments' using errcode='22023'; end if;
    insert into public.issue_attachments(id,issue_id,author_id,guest_session_id,name,size,path)
      values((payload->>'id')::uuid,report.id,actor,guest,payload->>'name',(payload->>'size')::integer,
        'report-attachments/'||report.project_id::text||'/'||report.id::text||'/'||(payload->>'id')::uuid::text) returning * into item;
  elsif operation in ('commit','remove','discard') then
    if item.id is null then
      if operation in ('remove','discard') then return null; end if;
      raise exception 'Attachment unavailable' using errcode='42501';
    end if;
    if item.author_id is distinct from actor or item.guest_session_id is distinct from guest then raise exception 'Not authorized' using errcode='42501'; end if;
    if operation='commit' then
      if item.removing or not exists(select 1 from storage.objects where bucket_id='report-attachments' and name=item.path
        and metadata->>'mimetype'='application/octet-stream' and metadata->>'size' ~ '^[0-9]+$' and (metadata->>'size')::bigint=item.size) then
        raise exception 'Attachment unavailable' using errcode='42501'; end if;
      update public.issue_attachments set committed=true where id=item.id returning * into item;
    else
      if item.committed then raise exception 'Not authorized' using errcode='42501'; end if;
      if operation='remove' then update public.issue_attachments set removing=true where id=item.id returning * into item;
      elsif item.removing then delete from public.issue_attachments where id=item.id;
      else raise exception 'Removal not started' using errcode='22023'; end if;
    end if;
  else raise exception 'Unknown operation' using errcode='22023'; end if;
  return to_jsonb(item);
end;
$$;
revoke all on function public.report_actor(text,uuid),public.report_operation(text,uuid,text,jsonb),
  public.report_page(text,uuid,jsonb),public.report_attachment_operation(text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.report_operation(text,uuid,text,jsonb),
  public.report_page(text,uuid,jsonb),public.report_attachment_operation(text,uuid,text,jsonb) to anon,authenticated;
commit;
