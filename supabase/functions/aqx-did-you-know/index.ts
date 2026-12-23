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
  if (new URL(req.url).searchParams.get("articles") === "1") {
    try {
      const feedUrl = "https://aqx-alqurmani.blogspot.com/feeds/posts/default/-/" + encodeURIComponent("هل تعرف؟") + "?alt=json&max-results=100";
      const feedResponse = await fetch(feedUrl, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
      if (!feedResponse.ok) return json({ error: "blogger_feed_unavailable" }, 502);
      const feed = await feedResponse.json();
      const entries = (feed?.feed?.entry ?? []).map((entry: any) => {
        const content = String(entry.content?.$t ?? entry.summary?.$t ?? "");
        const image = String(entry.media$thumbnail?.url ?? content.match(/<img[^>]+src=["']([^"']+)/i)?.[1] ?? "");
        const link = String(entry.link?.find((x: any) => x.rel === "alternate")?.href ?? "");
        return { title: String(entry.title?.$t ?? "اكتشاف جديد"), image, url: link };
      }).filter((item: any) => item.title && item.image.startsWith("http") && item.url.startsWith("http"));
      for (let i = entries.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [entries[i], entries[j]] = [entries[j], entries[i]];
      }
      return json({ ok: true, items: entries.slice(0, 3) });
    } catch (error) {
      console.error("[did_you_know] Blogger feed error", error instanceof Error ? error.message : String(error));
      return json({ error: "blogger_feed_failed" }, 502);
    }
  }
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return json({ error: "server_not_configured" }, 500);
  const db = createClient(url, key, { auth: { persistSession: false } });
  const { count, error: countError } = await db.from("aqx_did_you_know_entries")
    .select("id", { count: "exact", head: true }).eq("approved", true);
  if (countError || !count) return json({ error: "fact_bank_empty" }, 503);
  const hour = Math.floor(Date.now() / 3600000);
  const offset = hour % count;
  const { data, error } = await db.from("aqx_did_you_know_entries")
    .select("id,title,fact_text,category,source_url,source_label,origin")
    .eq("approved", true).order("id", { ascending: true }).range(offset, offset);
  if (error || !data?.length) return json({ error: "fact_load_failed" }, 503);
  return json({
    ok: true,
    fact: data[0],
    rotation: { hour_bucket: hour, changes_at: (hour + 1) * 3600000, total: count }
  });
});