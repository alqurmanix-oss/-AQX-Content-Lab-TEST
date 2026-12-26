CREATE OR REPLACE FUNCTION public.aqx_home_market_ticker()
 RETURNS TABLE(symbol text, display_name text, asset_type text, price numeric, currency_code text, observed_at timestamp with time zone, change_pct numeric, provider_code text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with selected_instruments as (
    select i.id, i.symbol, i.name, i.asset_type
    from market_data.instruments i
    where i.is_active = true
      and (
        i.asset_type = 'forex'
        or (i.asset_type = 'commodity' and i.symbol in ('XAUUSD','XAGUSD','XPTUSD','XPDUSD'))
      )
  ),
  history as (
    select p.instrument_id, p.price, p.currency_code::text as currency_code,
      p.observed_at, s.provider_code,
      lag(p.price) over (partition by p.instrument_id order by p.observed_at, p.id) as previous_price,
      row_number() over (partition by p.instrument_id order by p.observed_at desc, p.id desc) as rn
    from market_data.price_observations p
    join selected_instruments i on i.id = p.instrument_id
    join market_data.data_sources s on s.id = p.source_id and s.is_active = true
  )
  select i.symbol::text, i.name::text, i.asset_type::text, h.price, h.currency_code,
    h.observed_at,
    case when h.previous_price is not null and h.previous_price <> 0
      then round(((h.price-h.previous_price)/h.previous_price)*100,4) else null end,
    h.provider_code::text
  from history h
  join selected_instruments i on i.id=h.instrument_id
  where h.rn=1
  order by case i.asset_type when 'forex' then 1 else 2 end, i.symbol;
$function$;
