-- =============================================================================
-- AVIATOR X — Supabase Schema, Row Level Security (RLS), and Atomic Wallet RPCs
-- Run this entire script once in your Supabase Dashboard -> SQL Editor.
-- =============================================================================

-- 1. PROFILES TABLE (linked 1:1 to auth.users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  display_name text not null default 'Pilot',
  phone text,
  avatar_url text,
  role text not null default 'USER' check (role in ('USER', 'SUPER_ADMIN', 'FINANCE_ADMIN', 'GAME_ADMIN', 'SUPPORT_ADMIN', 'MARKETING_ADMIN', 'ANALYTICS_ADMIN')),
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'SUSPENDED', 'SELF_EXCLUDED')),
  age_verified boolean not null default true,
  kyc_status text not null default 'UNVERIFIED' check (kyc_status in ('UNVERIFIED', 'PENDING', 'VERIFIED')),
  jurisdiction text not null default 'KE',
  referral_code text not null unique,
  referred_by_code text,
  demo_balance double precision not null default 10000,
  real_balance double precision not null default 0 check (real_balance >= 0),
  promo_credit_balance double precision not null default 0,
  expired_promo_balance double precision not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. M-PESA DEPOSITS TABLE
create table if not exists public.mpesa_deposits (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  idempotency_key text not null unique,
  phone text not null,
  amount_kes double precision not null check (amount_kes >= 10 and amount_kes <= 70000),
  checkout_request_id text not null unique,
  merchant_request_id text not null,
  mpesa_receipt text,
  status text not null default 'COMPLETED' check (status in ('PENDING', 'COMPLETED', 'FAILED', 'REVERSED')),
  result_desc text,
  created_at timestamptz not null default now()
);

create index if not exists idx_mpesa_deposits_user_id on public.mpesa_deposits(user_id);

-- 3. REAL ACCOUNT WITHDRAWAL REQUESTS TABLE (Min KSh 1,500 · 30% withholding · 3-5 hours)
create table if not exists public.withdrawal_requests (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  reference_code text not null unique,
  phone text not null,
  gross_amount_kes double precision not null check (gross_amount_kes >= 1500 and gross_amount_kes <= 500000),
  tax_amount_kes double precision not null,
  net_payout_kes double precision not null,
  processing_window text not null default '3-5 hours',
  status text not null default 'PROCESSING' check (status in ('PROCESSING', 'COMPLETED', 'REJECTED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_withdrawal_requests_user_id on public.withdrawal_requests(user_id);
create index if not exists idx_withdrawal_requests_status on public.withdrawal_requests(status);

-- 4. AUTO-CREATE PROFILE ON NEW SUPABASE SIGN-UP
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(coalesce(new.email, ''));
  v_name text := coalesce(nullif(trim(new.raw_user_meta_data->>'display_name'), ''), split_part(v_email, '@', 1), 'Pilot');
  v_phone text := nullif(trim(new.raw_user_meta_data->>'phone'), '');
  v_role text := case when v_email = 'samjakoyo26@gmail.com' then 'SUPER_ADMIN' else 'USER' end;
  v_ref text := 'AVX-' || upper(substr(replace(new.id::text, '-', ''), 1, 6));
  v_referred_by text := nullif(upper(trim(coalesce(new.raw_user_meta_data->>'referred_by_code', ''))), '');
begin
  if v_referred_by = v_ref or not exists (select 1 from public.profiles where referral_code = v_referred_by) then
    v_referred_by := null;
  end if;
  insert into public.profiles (id, email, display_name, phone, role, referral_code, referred_by_code)
  values (new.id, v_email, v_name, v_phone, v_role, v_ref, v_referred_by)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- 5. ENABLE ROW LEVEL SECURITY (RLS)
alter table public.profiles enable row level security;
alter table public.mpesa_deposits enable row level security;
alter table public.withdrawal_requests enable row level security;

-- Helper: check if caller is the authorized owner administrator
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    lower(coalesce(auth.jwt() ->> 'email', '')) = 'samjakoyo26@gmail.com'
    or exists (
      select 1 from public.profiles
      where id = auth.uid()
        and (lower(email) = 'samjakoyo26@gmail.com' or role = 'SUPER_ADMIN')
    );
$$;

-- Profiles policies: users can read own profile (admins can read all); users can only update display_name/phone via RPC or non-privileged fields
drop policy if exists "Users read own profile" on public.profiles;
create policy "Users read own profile"
  on public.profiles for select
  using (auth.uid() = id or public.is_admin());

drop policy if exists "Users update safe profile fields" on public.profiles;
create policy "Users update safe profile fields"
  on public.profiles for update
  using (auth.uid() = id)
  with check (
    auth.uid() = id
    and role = (select role from public.profiles where id = auth.uid())
    and real_balance = (select real_balance from public.profiles where id = auth.uid())
    and status = (select status from public.profiles where id = auth.uid())
  );

-- Deposits policies: users read own deposits; mutations go through RPC
drop policy if exists "Users read own deposits" on public.mpesa_deposits;
create policy "Users read own deposits"
  on public.mpesa_deposits for select
  using (auth.uid() = user_id or public.is_admin());

-- Withdrawals policies: users read own withdrawals; mutations go through RPC
drop policy if exists "Users read own withdrawals" on public.withdrawal_requests;
create policy "Users read own withdrawals"
  on public.withdrawal_requests for select
  using (auth.uid() = user_id or public.is_admin());

-- 6. ATOMIC REAL-ACCOUNT WITHDRAWAL RPC (Enforces KSh 1,500 min, 30% withholding, 3-5h window)
create or replace function public.request_real_withdrawal(
  p_phone text,
  p_amount_kes double precision
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_clean_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_norm_phone text;
  v_gross double precision := round(p_amount_kes::numeric, 2)::double precision;
  v_tax double precision;
  v_net double precision;
  v_ref text;
  v_new_balance double precision;
  v_row public.withdrawal_requests;
begin
  if v_uid is null then
    raise exception 'Unauthorized: Sign in required.';
  end if;

  if v_clean_phone ~ '^0[17][0-9]{8}$' then
    v_norm_phone := '254' || substr(v_clean_phone, 2);
  elsif v_clean_phone ~ '^[17][0-9]{8}$' then
    v_norm_phone := '254' || v_clean_phone;
  elsif v_clean_phone ~ '^254[17][0-9]{8}$' then
    v_norm_phone := v_clean_phone;
  else
    raise exception 'Enter a valid Kenyan M-PESA phone number (e.g. 0712345678).';
  end if;

  if v_gross is null or v_gross < 1500 then
    raise exception 'Minimum withdrawal is KSh 1,500.';
  end if;
  if v_gross > 500000 then
    raise exception 'Maximum single withdrawal is KSh 500,000.';
  end if;

  -- Atomic conditional debit to prevent double-spend / negative balance
  update public.profiles
     set real_balance = round((real_balance - v_gross)::numeric, 2)::double precision,
         updated_at = now()
   where id = v_uid
     and status = 'ACTIVE'
     and real_balance >= v_gross
   returning real_balance into v_new_balance;

  if not found then
    raise exception 'Insufficient Real balance for this withdrawal.';
  end if;

  v_tax := round((v_gross * 0.30)::numeric, 2)::double precision;
  v_net := round((v_gross - v_tax)::numeric, 2)::double precision;
  v_ref := 'WD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  insert into public.withdrawal_requests (
    user_id, reference_code, phone, gross_amount_kes, tax_amount_kes, net_payout_kes, processing_window, status
  )
  values (
    v_uid, v_ref, v_norm_phone, v_gross, v_tax, v_net, '3-5 hours', 'PROCESSING'
  )
  returning * into v_row;

  return jsonb_build_object(
    'id', v_row.id,
    'referenceCode', v_row.reference_code,
    'phone', v_row.phone,
    'grossAmountKes', v_row.gross_amount_kes,
    'processingWindow', v_row.processing_window,
    'status', v_row.status,
    'createdAt', v_row.created_at,
    'balanceAfter', v_new_balance
  );
end;
$$;

-- 7. ATOMIC M-PESA DEPOSIT RPC (Records deposit and credits Real balance)
create or replace function public.record_mpesa_deposit(
  p_phone text,
  p_amount_kes double precision,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_clean_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_norm_phone text;
  v_amount double precision := round(p_amount_kes::numeric, 2)::double precision;
  v_receipt text;
  v_new_balance double precision;
begin
  if v_uid is null then
    raise exception 'Unauthorized: Sign in required.';
  end if;

  if v_clean_phone ~ '^0[17][0-9]{8}$' then
    v_norm_phone := '254' || substr(v_clean_phone, 2);
  elsif v_clean_phone ~ '^[17][0-9]{8}$' then
    v_norm_phone := '254' || v_clean_phone;
  elsif v_clean_phone ~ '^254[17][0-9]{8}$' then
    v_norm_phone := v_clean_phone;
  else
    raise exception 'Enter a valid Kenyan M-PESA phone number (e.g. 0712345678).';
  end if;

  if v_amount is null or v_amount < 10 or v_amount > 70000 then
    raise exception 'Deposit amount must be between KSh 10 and KSh 70,000.';
  end if;

  v_receipt := 'MPX' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 7));

  insert into public.mpesa_deposits (
    user_id, idempotency_key, phone, amount_kes, checkout_request_id, merchant_request_id, mpesa_receipt, status, result_desc
  )
  values (
    v_uid,
    coalesce(nullif(trim(p_idempotency_key), ''), 'DEP-' || gen_random_uuid()::text),
    v_norm_phone,
    v_amount,
    'CHK-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)),
    'MR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
    v_receipt,
    'COMPLETED',
    'Deposit completed.'
  );

  update public.profiles
     set real_balance = round((real_balance + v_amount)::numeric, 2)::double precision,
         phone = coalesce(phone, v_norm_phone),
         updated_at = now()
   where id = v_uid
   returning real_balance into v_new_balance;

  return jsonb_build_object(
    'receipt', v_receipt,
    'balanceAfter', v_new_balance
  );
end;
$$;

-- 8. ADMIN WITHDRAWAL APPROVAL / REJECTION RPC (Owner admin only)
create or replace function public.admin_update_withdrawal(
  p_id bigint,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.withdrawal_requests;
begin
  if not public.is_admin() then
    raise exception 'Administrator privileges required.';
  end if;
  if p_status not in ('COMPLETED', 'REJECTED') then
    raise exception 'Status must be COMPLETED or REJECTED.';
  end if;

  update public.withdrawal_requests
     set status = p_status,
         updated_at = now()
   where id = p_id
     and status = 'PROCESSING'
   returning * into v_row;

  if not found then
    raise exception 'Withdrawal not found or already processed.';
  end if;

  if p_status = 'REJECTED' then
    update public.profiles
       set real_balance = round((real_balance + v_row.gross_amount_kes)::numeric, 2)::double precision,
           updated_at = now()
     where id = v_row.user_id;
  end if;

  return jsonb_build_object('id', v_row.id, 'status', v_row.status);
end;
$$;

-- 9. REFERRAL ATTRIBUTION & CLIENT DEPOSIT REVENUE RPCs
create or replace function public.apply_referral_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_code text := upper(trim(coalesce(p_code, '')));
  v_me public.profiles;
  v_inviter public.profiles;
begin
  if v_uid is null then
    raise exception 'Unauthorized: Sign in required.';
  end if;
  if v_code !~ '^[A-Z0-9-]{4,24}$' then
    raise exception 'Enter a valid referral code.';
  end if;

  select * into v_me from public.profiles where id = v_uid;
  if not found then
    raise exception 'Profile not found.';
  end if;
  if v_me.referred_by_code is not null then
    raise exception 'A referral code has already been linked to your account.';
  end if;
  if upper(v_me.referral_code) = v_code then
    raise exception 'Self-referral is not allowed.';
  end if;

  select * into v_inviter from public.profiles where upper(referral_code) = v_code;
  if not found then
    raise exception 'Referral code not found.';
  end if;

  update public.profiles
     set referred_by_code = v_inviter.referral_code,
         updated_at = now()
   where id = v_uid;

  return jsonb_build_object('ok', true, 'referralCode', v_inviter.referral_code);
end;
$$;

create or replace function public.get_my_referrals()
returns table (
  referred_id uuid,
  referred_name text,
  referred_email text,
  created_at timestamptz,
  total_deposited_kes double precision
)
language sql
stable
security definer
set search_path = public
as $$
  with me as (
    select id, referral_code from public.profiles where id = auth.uid()
  )
  select
    p.id as referred_id,
    p.display_name as referred_name,
    p.email as referred_email,
    p.created_at,
    coalesce(sum(case when d.status = 'COMPLETED' then d.amount_kes else 0 end), 0)::double precision as total_deposited_kes
  from public.profiles p
  join me on upper(p.referred_by_code) = upper(me.referral_code) and p.id <> me.id
  left join public.mpesa_deposits d on d.user_id = p.id
  group by p.id, p.display_name, p.email, p.created_at
  order by p.created_at desc;
$$;

-- 10. ATOMIC DEMO & REAL GAME BALANCE SYNC RPC
create or replace function public.sync_game_balance(
  p_account_type text,
  p_delta double precision,
  p_reason text default 'AVIATOR_ROUND'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_next_demo double precision;
  v_next_real double precision;
begin
  if v_uid is null then
    raise exception 'Unauthorized';
  end if;
  if p_account_type not in ('DEMO', 'SANDBOX_CASH') then
    raise exception 'Invalid account type';
  end if;
  if p_delta is null or abs(p_delta) > 500000 then
    raise exception 'Balance delta out of allowed bounds';
  end if;

  select * into v_profile from public.profiles where id = v_uid for update;
  if not found then
    raise exception 'Profile not found';
  end if;

  v_next_demo := v_profile.demo_balance;
  v_next_real := v_profile.real_balance;

  if p_account_type = 'SANDBOX_CASH' then
    v_next_real := greatest(0, round((v_profile.real_balance + p_delta)::numeric, 2)::double precision);
    update public.profiles
       set real_balance = v_next_real,
           updated_at = now()
     where id = v_uid;
  else
    v_next_demo := greatest(0, round((v_profile.demo_balance + p_delta)::numeric, 2)::double precision);
    update public.profiles
       set demo_balance = v_next_demo,
           updated_at = now()
     where id = v_uid;
  end if;

  return jsonb_build_object(
    'demoBalance', v_next_demo,
    'sandboxCashBalance', v_next_real
  );
end;
$$;

-- 11. BACKFILL EXISTING AUTH USERS INTO PUBLIC.PROFILES (Idempotent)
-- Ensures every previously registered user appears immediately in Admin Panel
insert into public.profiles (id, email, display_name, phone, role, referral_code, referred_by_code)
select
  u.id,
  lower(coalesce(u.email, '')),
  coalesce(nullif(trim(u.raw_user_meta_data->>'display_name'), ''), split_part(lower(coalesce(u.email, '')), '@', 1), 'Pilot'),
  nullif(trim(u.raw_user_meta_data->>'phone'), ''),
  case when lower(coalesce(u.email, '')) = 'samjakoyo26@gmail.com' then 'SUPER_ADMIN' else 'USER' end,
  'AVX-' || upper(substr(replace(u.id::text, '-', ''), 1, 6)),
  nullif(upper(trim(coalesce(u.raw_user_meta_data->>'referred_by_code', ''))), '')
from auth.users u
where coalesce(u.email, '') <> ''
on conflict (id) do update
  set role = case when lower(public.profiles.email) = 'samjakoyo26@gmail.com' then 'SUPER_ADMIN' else public.profiles.role end,
      referred_by_code = coalesce(public.profiles.referred_by_code, excluded.referred_by_code);

-- 12. CREATE PENDING M-PESA STK PUSH DEPOSIT RPC (Works even without service-role key)
create or replace function public.create_pending_mpesa_deposit(
  p_phone text,
  p_amount_kes double precision,
  p_idempotency_key text,
  p_checkout_request_id text,
  p_merchant_request_id text,
  p_result_desc text default 'STK Push sent to handset.'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_clean_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_norm_phone text;
  v_amount double precision := round(p_amount_kes::numeric, 2)::double precision;
begin
  if v_uid is null then
    raise exception 'Unauthorized: Sign in required.';
  end if;

  if v_clean_phone ~ '^0[17][0-9]{8}$' then
    v_norm_phone := '254' || substr(v_clean_phone, 2);
  elsif v_clean_phone ~ '^[17][0-9]{8}$' then
    v_norm_phone := '254' || v_clean_phone;
  elsif v_clean_phone ~ '^254[17][0-9]{8}$' then
    v_norm_phone := v_clean_phone;
  else
    raise exception 'Enter a valid Kenyan M-PESA phone number.';
  end if;

  if v_amount is null or v_amount < 10 or v_amount > 70000 then
    raise exception 'Deposit amount must be between KSh 10 and KSh 70,000.';
  end if;

  -- Ensure caller profile exists so FK constraint never fails
  insert into public.profiles (id, email, display_name, phone, role, referral_code)
  values (
    v_uid,
    coalesce(nullif(v_email, ''), v_uid::text || '@aviatorx.local'),
    coalesce(nullif(split_part(v_email, '@', 1), ''), 'Pilot'),
    v_norm_phone,
    case when v_email = 'samjakoyo26@gmail.com' then 'SUPER_ADMIN' else 'USER' end,
    'AVX-' || upper(substr(replace(v_uid::text, '-', ''), 1, 6))
  )
  on conflict (id) do nothing;

  insert into public.mpesa_deposits (
    user_id, idempotency_key, phone, amount_kes, checkout_request_id, merchant_request_id, status, result_desc
  )
  values (
    v_uid,
    coalesce(nullif(trim(p_idempotency_key), ''), 'STK-' || gen_random_uuid()::text),
    v_norm_phone,
    v_amount,
    p_checkout_request_id,
    coalesce(nullif(trim(p_merchant_request_id), ''), 'MR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))),
    'PENDING',
    coalesce(nullif(trim(p_result_desc), ''), 'STK Push sent to handset.')
  )
  on conflict (checkout_request_id) do nothing;

  return jsonb_build_object('ok', true, 'checkoutRequestId', p_checkout_request_id);
end;
$$;

-- 13. COMPLETE OR FAIL M-PESA DEPOSIT BY CHECKOUT ID (Idempotent caller RPC)
create or replace function public.complete_mpesa_deposit_by_checkout(
  p_checkout_request_id text,
  p_phone text,
  p_amount_kes double precision,
  p_idempotency_key text,
  p_mpesa_receipt text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing public.mpesa_deposits%rowtype;
  v_receipt text := coalesce(nullif(trim(p_mpesa_receipt), ''), 'MPX' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 7)));
  v_amount double precision := round(p_amount_kes::numeric, 2)::double precision;
  v_new_balance double precision;
begin
  if v_uid is null then
    raise exception 'Unauthorized: Sign in required.';
  end if;

  select * into v_existing
    from public.mpesa_deposits
   where checkout_request_id = p_checkout_request_id
     and user_id = v_uid
   for update;

  if found then
    if v_existing.status = 'COMPLETED' then
      select real_balance into v_new_balance from public.profiles where id = v_uid;
      return jsonb_build_object('receipt', coalesce(v_existing.mpesa_receipt, v_receipt), 'balanceAfter', coalesce(v_new_balance, 0));
    end if;

    update public.mpesa_deposits
       set status = 'COMPLETED',
           mpesa_receipt = v_receipt,
           result_desc = 'The service request is processed successfully.'
     where id = v_existing.id
       and status = 'PENDING';

    if found then
      update public.profiles
         set real_balance = round((real_balance + v_existing.amount_kes)::numeric, 2)::double precision,
             phone = coalesce(phone, v_existing.phone),
             updated_at = now()
       where id = v_uid
       returning real_balance into v_new_balance;
    else
      select real_balance into v_new_balance from public.profiles where id = v_uid;
    end if;

    return jsonb_build_object('receipt', v_receipt, 'balanceAfter', coalesce(v_new_balance, 0));
  end if;

  -- Fallback: insert new completed row and credit balance once
  insert into public.mpesa_deposits (
    user_id, idempotency_key, phone, amount_kes, checkout_request_id, merchant_request_id, mpesa_receipt, status, result_desc
  )
  values (
    v_uid,
    coalesce(nullif(trim(p_idempotency_key), ''), 'DEP-' || gen_random_uuid()::text),
    p_phone,
    v_amount,
    p_checkout_request_id,
    'MR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
    v_receipt,
    'COMPLETED',
    'The service request is processed successfully.'
  );

  update public.profiles
     set real_balance = round((real_balance + v_amount)::numeric, 2)::double precision,
         phone = coalesce(phone, p_phone),
         updated_at = now()
   where id = v_uid
   returning real_balance into v_new_balance;

  return jsonb_build_object('receipt', v_receipt, 'balanceAfter', coalesce(v_new_balance, 0));
end;
$$;

create or replace function public.mark_mpesa_deposit_failed(
  p_checkout_request_id text,
  p_result_desc text default 'Payment cancelled or failed.'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Unauthorized';
  end if;
  update public.mpesa_deposits
     set status = 'FAILED',
         result_desc = coalesce(nullif(trim(p_result_desc), ''), 'Payment cancelled or failed.')
   where checkout_request_id = p_checkout_request_id
     and user_id = v_uid
     and status = 'PENDING';
  return jsonb_build_object('ok', true);
end;
$$;

-- 14. OWNER-ADMIN USER MANAGEMENT & DEPOSIT RECONCILIATION RPCs
create or replace function public.admin_update_user(
  p_user_id uuid,
  p_status text default null,
  p_kyc_status text default null,
  p_role text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.profiles%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Administrator privileges required.';
  end if;
  if p_status is not null and p_status not in ('ACTIVE', 'SUSPENDED', 'SELF_EXCLUDED') then
    raise exception 'Invalid status.';
  end if;
  if p_kyc_status is not null and p_kyc_status not in ('UNVERIFIED', 'PENDING', 'VERIFIED') then
    raise exception 'Invalid KYC status.';
  end if;
  if p_role is not null and p_role not in ('USER', 'SUPER_ADMIN', 'FINANCE_ADMIN', 'GAME_ADMIN', 'SUPPORT_ADMIN', 'MARKETING_ADMIN', 'ANALYTICS_ADMIN') then
    raise exception 'Invalid role.';
  end if;

  update public.profiles
     set status = coalesce(p_status, status),
         kyc_status = coalesce(p_kyc_status, kyc_status),
         role = coalesce(p_role, role),
         updated_at = now()
   where id = p_user_id
   returning * into v_row;

  if not found then
    raise exception 'User profile not found.';
  end if;

  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'kycStatus', v_row.kyc_status, 'role', v_row.role);
end;
$$;

create or replace function public.admin_reconcile_deposit(
  p_deposit_id bigint,
  p_status text,
  p_receipt text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.mpesa_deposits%rowtype;
  v_receipt text;
  v_new_balance double precision;
begin
  if not public.is_admin() then
    raise exception 'Administrator privileges required.';
  end if;
  if p_status not in ('COMPLETED', 'FAILED') then
    raise exception 'Status must be COMPLETED or FAILED.';
  end if;

  select * into v_row from public.mpesa_deposits where id = p_deposit_id for update;
  if not found then
    raise exception 'Deposit not found.';
  end if;
  if v_row.status <> 'PENDING' then
    raise exception 'Deposit is already %.', v_row.status;
  end if;

  v_receipt := coalesce(nullif(trim(p_receipt), ''), v_row.mpesa_receipt, 'ADM' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 7)));

  update public.mpesa_deposits
     set status = p_status,
         mpesa_receipt = case when p_status = 'COMPLETED' then v_receipt else mpesa_receipt end,
         result_desc = case when p_status = 'COMPLETED' then 'Verified and credited by administrator.' else 'Marked failed by administrator.' end
   where id = p_deposit_id
     and status = 'PENDING';

  if p_status = 'COMPLETED' then
    update public.profiles
       set real_balance = round((real_balance + v_row.amount_kes)::numeric, 2)::double precision,
           updated_at = now()
     where id = v_row.user_id
     returning real_balance into v_new_balance;
  end if;

  return jsonb_build_object('id', p_deposit_id, 'status', p_status, 'receipt', v_receipt, 'balanceAfter', v_new_balance);
end;
$$;



