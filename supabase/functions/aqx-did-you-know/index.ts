import { createClient } from "npm:@supabase/supabase-js@2.49.1";
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const url = Deno.env.get("SUPABASE_URL"), key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return json({ error: "server_not_configured" }, 500);
  const db = createClient(url, key, { auth: { persistSession: false } });
  const { count, error: countError } = await db.from("aqx_did_you_know_entries").select("id", { count: "exact", head: true }).eq("approved", true);
  if (countError || !count) return json({ error: "fact_bank_empty" }, 503);
  const hour = Math.floor(Date.now() / 3600000), offset = hour % count;
  const { data, error } = await db.from("aqx_did_you_know_entries").select("id,title,fact_text,category,source_url,source_label,origin").eq("approved", true).order("id", { ascending: true }).range(offset, offset);
  if (error || !data?.length) return json({ error: "fact_load_failed" }, 503);
  return json({ ok: true, fact: data[0], rotation: { hour_bucket: hour, changes_at: (hour + 1) * 3600000, total: count } });
});