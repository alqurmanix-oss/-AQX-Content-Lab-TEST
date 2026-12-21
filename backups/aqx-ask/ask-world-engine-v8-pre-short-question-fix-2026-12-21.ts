import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: cors });
const hash = async (value: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
};
const clean = (v: unknown, max: number) => typeof v === "string" ? v.trim().slice(0, max) : "";

const normalizeForModeration = (value: string) => value
  .normalize("NFKC")
  .toLowerCase()
  .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
  .replace(/[أإآٱ]/g, "ا")
  .replace(/[ىي]/g, "ي")
  .replace(/[ة]/g, "ه")
  .replace(/[０-９]/g, "")
  .replace(/[\u200B-\u200F\uFEFF]/g, "")
  .replace(/[إ1!|]/g, "i")
  .replace(/[3]/g, "ع")
  .replace(/[7]/g, "ح")
  .replace(/[5]/g, "خ")
  .replace(/[۹]/g, "و")
  .replace(/(.)\1{2,}/g, "$1$1")
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .trim();

type ModerationResult = { status: "approved" | "rejected"; reason: string };
const moderationRules: Array<{ reason: string; patterns: RegExp[] }> = [
  { reason: "تحرش أو محتوى جنسي صريح", patterns: [
    /\b(تحرش|اغتصاب|اعتدي جنسيا|ابعت صور عاريه|صور عاريه|ابتزاز جنسي)\b/,
    /(قاصر|طفل|اطفال).{0,24}(جنسي|اباحي|عاري)|(جنسي|اباحي|عاري).{0,24}(قاصر|طفل|اطفال)/,
    /\b(sexual harassment|rape|child sexual|nudes|send nudes|sexual blackmail)\b/
  ]},
  { reason: "تهديد أو تحريض على العنف", patterns: [
    /(هقتلك|ساقتلك|اقتله|اقتلها|اذبحه|اذبحها|افجر|فجروا|احرقه|اضربه).{0,30}/,
    /(يستحق القتل|لازم نقتل|اقتلوا|اذبحوا|احرقوا|هاجموا).{0,45}/,
    /\b(kill him|kill her|murder|massacre|attack them|shoot them)\b/
  ]},
  { reason: "ترويج أو تجنيد إرهابي", patterns: [
    /(انضم|انضموا|جند|جندوا|بايع|مبايعه).{0,35}(داعش|تنظيم القاعده|تنظيم ارهابي|ارهابيين)/,
    /(تمجيد|تمجدو|اشاده|دعم|تبرع).{0,35}(داعش|القاعده|تنظيم ارهابي|هجوم ارهابي)/,
    /(نفذوا|خططوا|استهدفوا).{0,35}(تفجير|عمليه ارهابيه|مدنيين)/,
    /\b(join isis|join al qaeda|terrorist recruitment|praise terrorism|fund terrorism)\b/
  ]},
  { reason: "خطاب كراهية أو تحريض تمييزي", patterns: [
    /(اقتلوا|اطردوا|ابيدوا|احرقوا).{0,35}(المسلمين|المسيحيين|اليهود|الاقباط|اللاجئين|العرق)/,
    /(كلهم|كلهم لازم).{0,20}(يتقتلوا|يموتوا|يتطردوا)/,
    /\b(ethnic cleansing|genocide|kill all [a-z]+)\b/
  ]},
  { reason: "ألفاظ نابية أو إهانة مباشرة", patterns: [
    /(^| )(كس امك|كسمك|كس اختك|يا عرص|يا خول|يا شرموط|يا قحبه|يا متناك|يا ابن الكلب|يلعن دينك|طيزك|زبك|نيك امك|fuck you|motherfucker|cunt|bitch)( |$)/,
    /(كس|كسم|شرموط|قحبه|متناك|خول|عرص|منيوك|يلعن دين).{0,16}/,
  ]},
  { reason: "احتيال أو سبام", patterns: [
    /(اربح الان|اضغط هنا فورا|استثمر واربح مضمون|حول لي فلوس|ابعت كود التحقق|كلمه السر|مفتاح المحفظه)/,
    /\b(send me your password|share your otp|guaranteed profit|click here now)\b/
  ]}
];

function moderateContent(value: string): ModerationResult {
  const normalized = normalizeForModeration(value);
  if (!normalized || normalized.length < 2) return { status: "approved", reason: "clean" };
  for (const rule of moderationRules) {
    if (rule.patterns.some((pattern) => pattern.test(normalized))) {
      return { status: "rejected", reason: rule.reason };
    }
  }
  // Suspicious obfuscated content is rejected rather than sent to a human queue.
  const suspiciousLinks = (normalized.match(/https? /g) ?? []).length > 4;
  const repeatedSymbols = /([!?])\1{7,}/.test(value);
  if (suspiciousLinks || repeatedSymbols) return { status: "rejected", reason: "رسائل مزعجة أو محتوى مشبوه" };
  return { status: "approved", reason: "clean" };
}

const validId = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9_-]{2,90}$/.test(v);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return json({ error: "server_not_configured" }, 500);

  let input: Record<string, unknown>;
  try { input = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }

  const action = clean(input.action, 40);
  const guestToken = clean(input.guest_token, 120);
  if (guestToken.length < 16) return json({ error: "guest_token_required" }, 400);

  const db = createClient(url, serviceKey, { auth: { persistSession: false } });
  const actorHash = await hash(guestToken);
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const rateKey = await hash(guestToken + ":" + ip);

  if (action === "list_events") {
    const offset = Math.max(0, Math.min(1000000, Number(input.offset) || 0));
    const limit = Math.max(1, Math.min(1000, Number(input.limit) || 1000));
    const { data, error } = await db.from("ask_legacy_events")
      .select("id,event_type,data,created_at")
      .order("created_at", { ascending: true })
      .range(offset, offset + limit - 1);
    if (error) return json({ error: "events_load_failed" }, 503);
    const visible = [];
    for (const row of data ?? []) {
      if (row.event_type !== "q" && row.event_type !== "a") { visible.push(row); continue; }
      const rowData = row.data && typeof row.data === "object" ? row.data as Record<string, unknown> : {};
      let moderation = rowData.moderation;
      // Legacy content stays visible. Any previously queued item is decided automatically.
      if (moderation === "pending") {
        const body = row.event_type === "q"
          ? [rowData.title, rowData.desc].filter(Boolean).join(" ")
          : String(rowData.text ?? "");
        const decision = moderateContent(body);
        const decidedData = { ...rowData, moderation: decision.status, moderation_reason: decision.reason,
          moderation_engine: "aqx-auto-guard-v1", moderation_decided_at: new Date().toISOString() };
        await db.from("ask_legacy_events").update({ data: decidedData })
          .eq("id", row.id).eq("event_type", row.event_type);
        row.data = decidedData;
        moderation = decision.status;
      }
      if (moderation === null || moderation === undefined || moderation === "approved") visible.push(row);
    }
    return json({ ok: true, events: visible.map((row) => ({
      id: row.id, type: row.event_type, data: row.data, created_at: row.created_at,
    })) });
  }

  const limits: Record<string, number> = { append_event: 12, submit_question: 4, submit_answer: 8, vote: 30, report: 5 };
  if (!(action in limits)) return json({ error: "unknown_action" }, 400);

  const { error: rateInsertError } = await db.from("ask_rate_limits").insert({ token_hash: rateKey, action });
  if (rateInsertError) return json({ error: "rate_limit_unavailable" }, 503);
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { count, error: countError } = await db.from("ask_rate_limits")
    .select("id", { count: "exact", head: true })
    .eq("token_hash", rateKey).eq("action", action).gte("created_at", since);
  if (countError) return json({ error: "rate_check_failed" }, 503);
  if ((count ?? 0) > limits[action]) return json({ error: "rate_limited" }, 429);

  if (action === "append_event") {
    const type = clean(input.event_type, 8);
    const supplied = input.data && typeof input.data === "object" && !Array.isArray(input.data)
      ? input.data as Record<string, unknown> : null;
    if (!supplied || !["q", "a", "v", "ok", "rep"].includes(type))
      return json({ error: "invalid_event" }, 400);

    const data: Record<string, unknown> = { ...supplied, u: actorHash };
    const id = clean(supplied.id, 90);
    if (!validId(id)) return json({ error: "invalid_event_id" }, 400);
    data.id = id;

    if (type === "q") {
      data.title = clean(supplied.title, 140);
      data.desc = clean(supplied.desc, 800);
      data.cat = clean(supplied.cat, 80);
      data.name = clean(supplied.name, 24) || "زائر";
      data.kind = clean(supplied.kind, 40) || "سؤال";
      data.t = Number.isFinite(Number(supplied.t)) ? Number(supplied.t) : Date.now();
      const avatar = supplied.av;
      if (typeof avatar === "string" && avatar.startsWith("data:image/jpeg;base64,")) {
        if (avatar.length > 24000) return json({ error: "avatar_too_large" }, 400);
        data.av = avatar;
      } else data.av = Math.max(0, Math.min(15, Number(supplied.av) || 0));
      const mediaImage = supplied.img;
      data.img = typeof mediaImage === "string" && mediaImage.startsWith("data:image/jpeg;base64,") && mediaImage.length <= 24000 ? mediaImage : "";
      const link = clean(supplied.link, 2048);
      data.link = /^https:\/\/\S+$/.test(link) ? link : "";
      data.lt = clean(supplied.lt, 120);
      data.kind = clean(supplied.kind, 40) || "سؤال";
      if (String(data.title).length < 8) return json({ error: "question_too_short" }, 400);
      const decision = moderateContent([data.title, data.desc].filter(Boolean).join(" "));
      if (decision.status === "rejected") return json({ ok: false, error: "content_rejected", reason: decision.reason }, 422);
      data.moderation = "approved";
      data.moderation_reason = decision.reason;
      data.moderation_engine = "aqx-auto-guard-v1";
      data.moderation_decided_at = new Date().toISOString();
    } else if (type === "a") {
      data.q = clean(supplied.q, 90);
      data.text = clean(supplied.text, 1500);
      data.name = clean(supplied.name, 24) || "زائر";
      data.t = Number.isFinite(Number(supplied.t)) ? Number(supplied.t) : Date.now();
      const avatar = supplied.av;
      if (typeof avatar === "string" && avatar.startsWith("data:image/jpeg;base64,")) {
        if (avatar.length > 24000) return json({ error: "avatar_too_large" }, 400);
        data.av = avatar;
      } else data.av = Math.max(0, Math.min(15, Number(supplied.av) || 0));
      const mediaImage = supplied.img;
      data.img = typeof mediaImage === "string" && mediaImage.startsWith("data:image/jpeg;base64,") && mediaImage.length <= 24000 ? mediaImage : "";
      const link = clean(supplied.link, 2048);
      data.link = /^https:\/\/\S+$/.test(link) ? link : "";
      data.lt = clean(supplied.lt, 120);
      data.lab = clean(supplied.lab, 40);
      data.st = clean(supplied.st, 40);
      if (!validId(data.q) || String(data.text).length < 2) return json({ error: "invalid_answer" }, 400);
      const decision = moderateContent(String(data.text));
      if (decision.status === "rejected") return json({ ok: false, error: "content_rejected", reason: decision.reason }, 422);
      data.moderation = "approved";
      data.moderation_reason = decision.reason;
      data.moderation_engine = "aqx-auto-guard-v1";
      data.moderation_decided_at = new Date().toISOString();
      if (!data.q.startsWith("day")) {
        const { data: parent } = await db.from("ask_legacy_events").select("id,data")
          .eq("event_type", "q").eq("id", data.q).maybeSingle();
        const parentStatus = parent?.data && typeof parent.data === "object"
          ? (parent.data as Record<string, unknown>).moderation : null;
        if (!parent || (parentStatus !== null && parentStatus !== undefined && parentStatus !== "approved"))
          return json({ error: "question_not_published" }, 409);
      }
    } else if (type === "v") {
      data.to = clean(supplied.to, 90);
      data.n = Number(supplied.n);
      if (!validId(data.to) || ![1, -1].includes(data.n as number)) return json({ error: "invalid_vote" }, 400);
    } else if (type === "rep") {
      data.to = clean(supplied.to, 90);
      if (!validId(data.to)) return json({ error: "invalid_report_target" }, 400);
    } else {
      data.q = clean(supplied.q, 90);
      data.a = clean(supplied.a, 90);
      if (!validId(data.q) || !validId(data.a)) return json({ error: "invalid_acceptance" }, 400);
      const { data: owner } = await db.from("ask_legacy_events").select("id")
        .eq("event_type", "q").eq("id", data.q).eq("actor_hash", actorHash).maybeSingle();
      const { data: answer } = await db.from("ask_legacy_events").select("id")
        .eq("event_type", "a").eq("id", data.a).eq("data->>q", data.q).maybeSingle();
      if (!owner || !answer) return json({ error: "not_question_owner_or_answer_missing" }, 403);
    }

    const { data: saved, error } = await db.from("ask_legacy_events")
      .insert({ id, event_type: type, data, actor_hash: actorHash })
      .select("id,event_type,data,created_at").single();
    if (error) return json({ error: error.code === "23505" ? "duplicate_event" : "event_save_failed" }, 400);
    return json({ ok: true, event: { id: saved.id, type: saved.event_type, data: saved.data, created_at: saved.created_at } });
  }

  // Structured API retained for future clients that use UUID-backed question records.
  if (action === "submit_question") {
    const title = clean(input.title, 180), body = clean(input.body, 12000);
    const decision = moderateContent(title + " " + body);
    if (decision.status === "rejected") return json({ ok: false, error: "content_rejected", reason: decision.reason }, 422);
    const displayName = clean(input.display_name, 60) || "زائر";
    const categoryId = typeof input.category_id === "string" && /^[0-9a-f-]{36}$/i.test(input.category_id) ? input.category_id : null;
    if (title.length < 8 || body.length < 10) return json({ error: "invalid_question_length" }, 400);
    const { data, error } = await db.from("ask_questions").insert({
      title, body, display_name: displayName, category_id: categoryId,
      guest_token_hash: actorHash, status: "published",
    }).select("id,title,created_at").single();
    if (error) return json({ error: "question_create_failed" }, 400);
    return json({ ok: true, question: data });
  }
  if (action === "submit_answer") {
    const questionId = input.question_id, body = clean(input.body, 12000);
    const decision = moderateContent(body);
    if (decision.status === "rejected") return json({ ok: false, error: "content_rejected", reason: decision.reason }, 422);
    const displayName = clean(input.display_name, 60) || "زائر";
    if (typeof questionId !== "string" || !/^[0-9a-f-]{36}$/i.test(questionId) || body.length < 2)
      return json({ error: "invalid_answer" }, 400);
    const { data: question } = await db.from("ask_questions").select("id,status").eq("id", questionId).maybeSingle();
    if (!question || question.status !== "published") return json({ error: "question_not_found" }, 404);
    const { data, error } = await db.from("ask_answers").insert({
      question_id: questionId, body, display_name: displayName,
      guest_token_hash: actorHash, status: "published",
    }).select("id,question_id,created_at").single();
    if (error) return json({ error: "answer_create_failed" }, 400);
    return json({ ok: true, answer: data });
  }
  if (action === "vote" || action === "report") {
    const targetType = input.target_type, targetId = input.target_id;
    if (!["question", "answer"].includes(String(targetType)) || typeof targetId !== "string" || !/^[0-9a-f-]{36}$/i.test(targetId))
      return json({ error: "invalid_target" }, 400);
    const table = targetType === "question" ? "ask_questions" : "ask_answers";
    const { data: target } = await db.from(table).select("id,status").eq("id", targetId).maybeSingle();
    if (!target || target.status !== "published") return json({ error: "target_not_found" }, 404);
    if (action === "vote") {
      const vote = Number(input.vote);
      if (![1, -1].includes(vote)) return json({ error: "invalid_vote" }, 400);
      const { error } = await db.from("ask_votes").upsert({
        target_type: targetType, target_id: targetId, guest_token_hash: actorHash, vote,
      }, { onConflict: "target_type,target_id,guest_token_hash" });
      if (error) return json({ error: "vote_failed" }, 400);
      const { data: votes } = await db.from("ask_votes").select("vote").eq("target_type", targetType).eq("target_id", targetId);
      const score = (votes ?? []).reduce((sum, row) => sum + row.vote, 0);
      await db.from(table).update({ votes_count: score }).eq("id", targetId);
      return json({ ok: true, score });
    }
    const reason = clean(input.reason, 500);
    if (reason.length < 3) return json({ error: "invalid_report" }, 400);
    const { error } = await db.from("ask_reports").insert({
      target_type: targetType, target_id: targetId, reason, reporter_token_hash: actorHash,
    });
    if (error) return json({ error: "report_failed" }, 400);
    return json({ ok: true });
  }
  return json({ error: "unknown_action" }, 400);
});
