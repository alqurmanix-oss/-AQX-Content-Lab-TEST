import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const URL = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(URL, KEY, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: cors });
const clean = (v: unknown, n: number) => typeof v === "string" ? v.trim().slice(0, n) : "";
const hash = async (v: string) => {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2,"0")).join("");
};
const pointsByLevel: Record<string, number> = { beginner: 2, intermediate: 4, advanced: 7, genius: 12 };
const validLevels = Object.keys(pointsByLevel);

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok:false, error:"method_not_allowed" },405);
  try {
    const body = await req.json().catch(() => null);
    const action = clean(body?.action,20);
    const token = clean(body?.guest_token,180);
    if (!body || token.length < 24) return json({ok:false,error:"guest_token_required"},400);
    const actorHash = await hash(token);
    if (action === "next") {
      const level = clean(body?.level,20);
      if (!validLevels.includes(level)) return json({ok:false,error:"invalid_level"},400);
      const { data: seen, error: seenErr } = await db.from("aqx_lightning_attempts")
        .select("question_id").eq("actor_hash",actorHash).limit(5000);
      if (seenErr) throw seenErr;
      const seenIds = new Set((seen || []).map(x => x.question_id));
      const { data: bank, error: bankErr } = await db.from("aqx_lightning_questions")
        .select("id,level_key,prompt").eq("level_key",level).eq("is_active",true).limit(1000);
      if (bankErr) throw bankErr;
      const available = (bank || []).filter(x => !seenIds.has(x.id));
      if (!available.length) return json({ok:true,empty:true,remaining:0});
      const chosen = available[Math.floor(Math.random()*available.length)];
      const { data: totals, error: totalErr } = await db.from("aqx_lightning_attempts")
        .select("points_earned").eq("actor_hash",actorHash).limit(5000);
      if (totalErr) throw totalErr;
      const balance = (totals || []).reduce((n,x) => n + Number(x.points_earned || 0),0);
      return json({ok:true,question:chosen,remaining:available.length,balance});
    }
    if (action === "answer") {
      const questionId = clean(body?.question_id,50);
      const answer = body?.answer;
      if (!/^[0-9a-f-]{36}$/i.test(questionId) || typeof answer !== "boolean")
        return json({ok:false,error:"invalid_answer"},400);
      const { data: q, error: qErr } = await db.from("aqx_lightning_questions")
        .select("id,level_key,answer,explanation").eq("id",questionId).eq("is_active",true).maybeSingle();
      if (qErr) throw qErr;
      if (!q) return json({ok:false,error:"question_not_found"},404);
      const { data: prior, error: priorErr } = await db.from("aqx_lightning_attempts")
        .select("id").eq("actor_hash",actorHash).eq("question_id",questionId).maybeSingle();
      if (priorErr) throw priorErr;
      if (prior) return json({ok:false,error:"already_answered"},409);
      const correct = answer === q.answer;
      const earned = correct ? pointsByLevel[q.level_key] : 0;
      const { error: saveErr } = await db.from("aqx_lightning_attempts").insert({
        actor_hash:actorHash, question_id:questionId, is_correct:correct, points_earned:earned
      });
      if (saveErr) {
        if (saveErr.code === "23505") return json({ok:false,error:"already_answered"},409);
        throw saveErr;
      }
      const { data: totals, error: totalErr } = await db.from("aqx_lightning_attempts")
        .select("points_earned,is_correct").eq("actor_hash",actorHash).limit(5000);
      if (totalErr) throw totalErr;
      const balance = (totals || []).reduce((n,x) => n + Number(x.points_earned || 0),0);
      return json({ok:true,correct,earned,balance,explanation:q.explanation,level:q.level_key});
    }
    if (action === "score") {
      const { data: totals, error } = await db.from("aqx_lightning_attempts")
        .select("points_earned,is_correct").eq("actor_hash",actorHash).limit(5000);
      if (error) throw error;
      const rows = totals || [];
      return json({ok:true,balance:rows.reduce((n,x)=>n+Number(x.points_earned||0),0),
        answered:rows.length,correct:rows.filter(x=>x.is_correct).length});
    }
    return json({ok:false,error:"unknown_action"},400);
  } catch (e) {
    console.error("AQX lightning API:", e instanceof Error ? e.message : String(e));
    return json({ok:false,error:"service_unavailable"},503);
  }
});