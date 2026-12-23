import { createClient } from "npm:@supabase/supabase-js@2.49.1";
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
const labelKey = (value: unknown) => String(value ?? "")
  .toLowerCase()
  .replace(/[أإآ]/g, "ا")
  .replace(/[؟?!.,،:;ـ]/g, "")
  .replace(/\s+/g, "");
const parseEntries = (feed: any) => Array.isArray(feed?.feed?.entry) ? feed.feed.entry : [];
const articleFrom = (entry: any) => {
  const content = String(entry.content?.$t ?? entry.summary?.$t ?? "");
  const imageMatch = content.match(/<img\b[^>]*(?:src|data-src|data-original)=[\"']([^\"']+)/i);
  const image = String(entry.media$thumbnail?.url ?? imageMatch?.[1] ?? "").replace(/\/s\d+(?:-[^/]*)?\//, "/s800/");
  const link = String(entry.link?.find((x: any) => x.rel === "alternate")?.href ?? "");
  return { title: String(entry.title?.$t ?? "اكتشاف جديد"), image: image.startsWith("http") ? image : "", url: link };
};
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  if (new URL(req.url).searchParams.get("articles") === "1") {
    try {
      const base = "https://aqx-alqurmani.blogspot.com/feeds/posts/default";
      const params = "?alt=json&max-results=500";
      const labelUrl = base + "/-/" + encodeURIComponent("هل تعرف؟") + params;
      const labelResponse = await fetch(labelUrl, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
      if (!labelResponse.ok) return json({ error: "blogger_feed_unavailable", status: labelResponse.status }, 502);
      const labelFeed = await labelResponse.json();
      let rawEntries = parseEntries(labelFeed);
      let source = "label-feed";
      if (!rawEntries.length) {
        const allResponse = await fetch(base + params, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
        if (!allResponse.ok) return json({ error: "blogger_feed_unavailable", status: allResponse.status }, 502);
        const allFeed = await allResponse.json();
        rawEntries = parseEntries(allFeed).filter((entry: any) =>
          (entry.category ?? []).some((category: any) => {
            const term = labelKey(category?.term);
            return term === labelKey("هل تعرف؟") || term.startsWith(labelKey("هل تعرف"));
          })
        );
        source = "label-filter-fallback";
      }
      const entries = rawEntries.map(articleFrom).filter((item: any) =>
        item.title && item.url.startsWith("http")
      );
      for (let i = entries.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [entries[i], entries[j]] = [entries[j], entries[i]];
      }
      return json({ ok: true, items: entries.slice(0, 3), total_found: entries.length, source });
    } catch (error) {
      console.error("[did_you_know] Blogger feed error", error instanceof Error ? error.message : String(error));
      return json({ error: "blogger_feed_failed" }, 502);
    }
  }
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return json({ error: "server_not_configured" }, 500);
  const db = createClient(url, key, { auth: { persistSession: false } });
  const params = new URL(req.url).searchParams;
  if (params.get("community") === "1") {
    const offset = Math.max(0, Math.min(100000, Number(params.get("offset") || 0)));
    const limit = Math.max(1, Math.min(5, Number(params.get("limit") || 5)));
    const ascending = params.get("sort") === "oldest";
    const { data: items, error: listError, count: total } = await db.from("aqx_did_you_know_entries")
      .select("id,title,fact_text,category,author_name,author_avatar,published_at,created_at,source_event_id", { count: "exact" })
      .eq("approved", true).eq("origin", "community")
      .order("published_at", { ascending }).range(offset, offset + limit - 1);
    if (listError) return json({ error: "community_facts_load_failed" }, 503);
    const ids = (items || []).map((item: any) => String(item.source_event_id || ""));
    const { data: voteRows } = await db.from("ask_legacy_events").select("data").eq("event_type", "v").limit(10000);
    const votes = (voteRows || []).map((row: any) => row.data || {}).filter((v: any) => ids.includes(String(v.to || "")));
    const enriched = (items || []).map((item: any) => {
      const related = votes.filter((v: any) => String(v.to) === String(item.source_event_id));
      return { ...item, likes: related.filter((v: any) => Number(v.n) === 1).length, dislikes: related.filter((v: any) => Number(v.n) === -1).length };
    });
    return json({ ok: true, items: enriched, total: total || 0, offset, limit, has_more: offset + enriched.length < (total || 0) });
  }
  const { count, error: countError } = await db.from("aqx_did_you_know_entries")
    .select("id", { count: "exact", head: true }).eq("approved", true);
  if (countError || !count) return json({ error: "fact_bank_empty" }, 503);
  const hour = Math.floor(Date.now() / 3600000);
  const offset = hour % count;
  const { data, error } = await db.from("aqx_did_you_know_entries")
    .select("id,title,fact_text,category,source_url,source_label,origin,author_name,author_avatar,published_at")
    .eq("approved", true).order("id", { ascending: true }).range(offset, offset);
  if (error || !data?.length) return json({ error: "fact_load_failed" }, 503);

  // Newly approved community facts take priority immediately for the rest of the current hour.
  // The page polls this endpoint, so an approval appears without a page reload.
  const hourStart = new Date(hour * 3600000).toISOString();
  const { data: freshCommunity } = await db.from("aqx_did_you_know_entries")
    .select("id,title,fact_text,category,source_url,source_label,origin,author_name,author_avatar,published_at")
    .eq("approved", true).eq("origin", "community")
    .gte("created_at", hourStart)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  const selectedFact = freshCommunity || data[0];

  return json({
    ok: true,
    fact: selectedFact,
    priority: Boolean(freshCommunity),
    rotation: { hour_bucket: hour, changes_at: (hour + 1) * 3600000, total: count }
  });
});