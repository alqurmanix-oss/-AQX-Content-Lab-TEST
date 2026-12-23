import { createClient } from "npm:@supabase/supabase-js@2.49.1";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: cors });
const clean = (v: unknown, max: number) => typeof v === "string" ? v.trim().slice(0, max) : "";
async function hash(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes)).map(x => x.toString(16).padStart(2, "0")).join("");
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const url = Deno.env.get("SUPABASE_URL") || "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!url || !key) return json({ error: "server_not_configured" }, 500);
  const db = createClient(url, key, { auth: { persistSession: false } });
  let input: Record<string, unknown>;
  try { input = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
  const action = clean(input.action, 30);
  const token = clean(input.guest_token, 500);
  if (!token) return json({ error: "guest_token_required" }, 400);
  const actorHash = await hash(token);

  if (action === "list") {
    const { data: events, error: eventError } = await db.from("ask_legacy_events")
      .select("id,data,created_at").eq("event_type", "q")
      .eq("data->>kind", "تحدي الذكاء").eq("data->>moderation", "approved")
      .order("created_at", { ascending: false }).limit(1000);
    if (eventError) return json({ error: "community_sync_failed" }, 503);
    const rows = (events || []).map((row: any) => {
      const d = row.data && typeof row.data === "object" ? row.data : {};
      return {
        id: "community-" + row.id, question: clean(d.challenge_question_full || d.title, 300),
        category: clean(d.cat, 60) || "تحدي المجتمع", origin: "community",
        approved: true, is_seed: false, source_event_id: row.id,
        author_name: clean(d.name, 24) || "عضو المجتمع",
        author_avatar: d.av ?? 0, author_hash: clean(d.u, 100),
        answer: clean(d.challenge_answer || d.desc, 1800),
        explanation: clean(d.challenge_explanation, 1800),
        published_at: row.created_at, created_at: row.created_at
      };
    }).filter((x: any) => x.question.length > 0);
    if (rows.length) {
      const { error } = await db.from("aqx_intelligence_challenges").upsert(rows, { onConflict: "source_event_id" });
      if (error) return json({ error: "community_store_sync_failed" }, 503);
    }
    const { data: items, error } = await db.from("aqx_intelligence_challenges")
      .select("id,question,category,origin,is_seed,author_name,author_avatar,answer,explanation,duration_seconds,published_at,created_at")
      .eq("approved", true).in("origin", ["seed", "community"])
      .order("created_at", { ascending: true }).limit(1200);
    if (error) return json({ error: "challenge_pool_load_failed" }, 503);
    const ids = (items || []).map((x: any) => x.id);
    const communityIds = (items || []).filter((x: any) => x.origin === "community").map((x: any) => x.id);
    const [reactions, answers] = await Promise.all([
      communityIds.length ? db.from("aqx_intelligence_reactions").select("challenge_id,reaction").in("challenge_id", communityIds) : Promise.resolve({ data: [] }),
      ids.length ? db.from("aqx_intelligence_answers").select("id,challenge_id,author_name,author_avatar,answer,duration_seconds,created_at").in("challenge_id", ids).order("created_at", { ascending: false }).limit(1000) : Promise.resolve({ data: [] })
    ]);
    const counts: Record<string, { likes: number; dislikes: number }> = {};
    for (const r of reactions.data || []) {
      const c = counts[r.challenge_id] || (counts[r.challenge_id] = { likes: 0, dislikes: 0 });
      if (r.reaction === 1) c.likes++; else if (r.reaction === -1) c.dislikes++;
    }
    const answerMap: Record<string, any[]> = {};
    for (const a of answers.data || []) (answerMap[a.challenge_id] || (answerMap[a.challenge_id] = [])).push(a);
    return json({ ok: true, items: (items || []).map((x: any) => ({
      ...x, likes: counts[x.id]?.likes || 0, dislikes: counts[x.id]?.dislikes || 0,
      answers: (answerMap[x.id] || []).slice(0, 3)
    })) });
  }

  if (action === "create") {
    const question = clean(input.question, 280);
    const name = clean(input.author_name, 32) || "عضو المجتمع";
    const category = clean(input.category, 40) || "تحدي المجتمع";
    const duration = Math.max(15, Math.min(600, Number(input.duration_seconds) || 60));
    const answer = clean(input.answer, 1800);
    const explanation = clean(input.explanation, 1800);
    const avatar = Math.max(0, Math.min(15, Number(input.author_avatar) || 0));
    if (question.length < 8) return json({ error: "challenge_too_short" }, 400);
    const { count } = await db.from("ask_legacy_events")
      .select("id", { count: "exact", head: true })
      .eq("actor_hash", actorHash).eq("event_type", "q")
      .eq("data->>kind", "تحدي الذكاء")
      .gte("created_at", new Date(Date.now() - 60_000).toISOString());
    if ((count || 0) >= 2) return json({ error: "publish_rate_limited" }, 429);
    const eventId = crypto.randomUUID();
    const reviewResponse = await fetch(url + "/functions/v1/ask-world-engine", {
      method: "POST",
      headers: { "Content-Type": "application/json", "apikey": key, "Authorization": "Bearer " + key },
      body: JSON.stringify({
        action: "append_event", guest_token: token, event_type: "q",
        data: {
          id: eventId, title: question.slice(0, 140), challenge_question_full: question,
          desc: "", cat: category, name, av: avatar, t: Date.now(),
          kind: "تحدي الذكاء", challenge_answer: answer,
          challenge_explanation: explanation, duration_seconds: duration
        }
      }),
      signal: AbortSignal.timeout(15000)
    }).catch(() => null);
    const reviewResult = reviewResponse ? await reviewResponse.json().catch(() => ({})) : {};
    if (!reviewResponse?.ok || !reviewResult?.ok) {
      const reason = clean(reviewResult?.error, 80) || "moderation_submission_failed";
      return json({ error: reason }, reviewResponse?.status && reviewResponse.status >= 400 ? reviewResponse.status : 503);
    }
    return json({
      ok: true, pending_review: true, published: false,
      event_id: reviewResult.event?.id || eventId,
      telegram_review_sent: Boolean(reviewResult.telegram?.sent)
    });
  }

  if (action === "vote") {
    const id = clean(input.challenge_id, 120);
    const reaction = Number(input.reaction);
    if (!id || ![1, -1].includes(reaction)) return json({ error: "invalid_vote" }, 400);
    const { data: challenge } = await db.from("aqx_intelligence_challenges").select("id").eq("id", id).eq("approved", true).maybeSingle();
    if (!challenge) return json({ error: "challenge_not_found" }, 404);
    const { error } = await db.from("aqx_intelligence_reactions").upsert(
      { challenge_id: id, actor_hash: actorHash, reaction },
      { onConflict: "challenge_id,actor_hash" }
    );
    if (error) return json({ error: "vote_failed" }, 400);
    const { data: votes } = await db.from("aqx_intelligence_reactions").select("reaction").eq("challenge_id", id);
    const likes = (votes || []).filter((x: any) => x.reaction === 1).length;
    const dislikes = (votes || []).filter((x: any) => x.reaction === -1).length;
    return json({ ok: true, likes, dislikes });
  }

  if (action === "answer") {
    const id = clean(input.challenge_id, 120);
    const answer = clean(input.answer, 1800);
    const name = clean(input.author_name, 24) || "زائر";
    const avatar = typeof input.author_avatar === "string" && input.author_avatar.startsWith("data:image/jpeg;base64,")
      ? (input.author_avatar.length <= 24000 ? input.author_avatar : "")
      : Math.max(0, Math.min(15, Number(input.author_avatar) || 0));
    const duration = Math.max(15, Math.min(600, Number(input.duration_seconds) || 60));
    if (!id || answer.length < 2) return json({ error: "answer_too_short" }, 400);
    const { data: challenge } = await db.from("aqx_intelligence_challenges").select("id").eq("id", id).eq("approved", true).maybeSingle();
    if (!challenge) return json({ error: "challenge_not_found" }, 404);
    const { data, error } = await db.from("aqx_intelligence_answers").insert({
      challenge_id: id, actor_hash: actorHash, author_name: name, author_avatar: avatar,
      answer, duration_seconds: duration
    }).select("id,created_at").single();
    if (error) return json({ error: "answer_save_failed" }, 400);
    return json({ ok: true, answer: data });
  }
  return json({ error: "unknown_action" }, 400);
});