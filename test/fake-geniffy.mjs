// A stand-in for Geniffy's sign-in and MCP server, strict where the real one is: PKCE checked, codes used once,
// refresh tokens rotated, and a refresh token used twice ends the whole sign-in.
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";

const id = (p) => `${p}${randomBytes(12).toString("hex")}`;

export async function startFake({ accessTtl = 3600, scope = "memory:read memory:write" } = {}) {
  const s = {
    clients: new Map(), codes: new Map(), access: new Map(), refresh: new Map(),
    refreshCalls: 0, revoked: [], remembered: [], ended: false, deny: false, scope, accessTtl,
    key: null, briefing: null, briefed: [],   // set briefing to answer the briefing tool, as a Geniffy with briefings does
    // set turn (args => reply) to answer a briefing asked for one prompt, as a Geniffy with turns (3.13) does; left
    // null, such a call is answered as any briefing is, as a Geniffy from before turns would
    turn: null, turns: [],
    // set skills (an array) to answer the skills tools, as a Geniffy with skills does: a skill with `only` is matched
    // only by an error holding those words
    skills: null, matched: [], listed: [], checked: [], outcomes: [],
    // set attempts (an array) beside skills, as a Geniffy 3.10 does: fixes tried before that did not work, matched by
    // `only` the same way; left null, the skills tool sends none, as a Geniffy from before 3.10
    attempts: null,
    // 0.6: the project's rules beside its skills in the list (a Geniffy server from 7 Dec), and its AGENTS.md section
    rules: null, agentsMd: "",
    // a save that takes a while, and one refused once so many went through (the network gone halfway)
    slowMs: 0, refuseAfter: null,
    // 0.9, teams: the place the next approval saves into, as the person chooses it on Geniffy's approval screen
    // ({ id: a team's id or null for Personal, name }); left null, answers name no place, as a Geniffy from before
    // teams. placeOf: each sign-in's place; left: the teams the person is no longer in; into: where each tool call went.
    place: null, placeOf: new Map(), left: new Set(), into: [],
    // 0.7: what "geniffy feedback" sent, and the words a refusal of it says (as Geniffy says too much in an hour)
    feedback: [], refuseFeedback: null,
    // 0.7: a Geniffy that does not answer its tools (down), for the line that says so
    down: false,
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, base);
    let raw = "";
    for await (const c of req) raw += c;
    const json = (status, obj, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(obj));
    };
    const form = () => Object.fromEntries(new URLSearchParams(raw));
    const issue = (family) => {
      const at = id("gnf_at_"), rt = id("gnf_rt_");
      s.access.set(at, { exp: Date.now() + s.accessTtl * 1000, family });
      s.refresh.set(rt, { family, used: false });
      const place = s.placeOf.get(family);
      return { access_token: at, refresh_token: rt, token_type: "Bearer", expires_in: s.accessTtl, scope: s.scope,
               ...(place ? { geniffy_place: place } : {}) };
    };
    const gone = (place) => `You're no longer in ${place.name}. Sign in again to choose where your agent saves.`;

    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return json(200, { issuer: base, authorization_endpoint: `${base}/oauth/authorize`,
                         token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register`,
                         revocation_endpoint: `${base}/oauth/revoke`, code_challenge_methods_supported: ["S256"] });
    }
    if (url.pathname === "/oauth/register" && req.method === "POST") {
      const body = JSON.parse(raw);
      const clientId = id("gnfc_");
      s.clients.set(clientId, body);
      return json(201, { client_id: clientId, ...body });
    }
    if (url.pathname === "/oauth/authorize") {
      const q = url.searchParams;
      const client = s.clients.get(q.get("client_id"));
      if (!client || !client.redirect_uris.includes(q.get("redirect_uri")) || q.get("code_challenge_method") !== "S256") {
        return json(400, { error: "invalid_request" });
      }
      const back = new URL(q.get("redirect_uri"));
      back.searchParams.set("state", q.get("state"));
      back.searchParams.set("iss", base);
      if (s.deny) {
        back.searchParams.set("error", "access_denied");
      } else {
        const code = id("code_");
        s.codes.set(code, { client: q.get("client_id"), redirect: q.get("redirect_uri"), challenge: q.get("code_challenge"),
                            place: s.place });
        back.searchParams.set("code", code);
      }
      res.writeHead(302, { Location: back.toString() }).end();
      return;
    }
    if (url.pathname === "/oauth/token" && req.method === "POST") {
      const f = form();
      if (f.grant_type === "authorization_code") {
        const c = s.codes.get(f.code);
        s.codes.delete(f.code);
        const verified = c && createHash("sha256").update(f.code_verifier || "").digest("base64url") === c.challenge;
        if (!verified || c.redirect !== f.redirect_uri || c.client !== f.client_id) return json(400, { error: "invalid_grant" });
        const family = id("family_");
        if (c.place) s.placeOf.set(family, c.place);
        return json(200, issue(family));
      }
      if (f.grant_type === "refresh_token") {
        s.refreshCalls += 1;
        const r = s.refresh.get(f.refresh_token);
        if (!r || s.ended) return json(400, { error: "invalid_grant" });
        const place = s.placeOf.get(r.family);
        if (place?.id && s.left.has(place.id)) {
          return json(400, { error: "invalid_grant", error_description: gone(place), geniffy_reason: "not_in_team" });
        }
        if (r.used) {
          s.ended = true; // reuse: the whole sign-in ends, as Geniffy's does
          return json(400, { error: "invalid_grant" });
        }
        r.used = true;
        return json(200, issue(r.family));
      }
      return json(400, { error: "unsupported_grant_type" });
    }
    if (url.pathname === "/oauth/revoke" && req.method === "POST") {
      s.revoked.push(form());
      return json(200, {});
    }
    if (url.pathname === "/mcp" && req.method === "POST") {
      const token = (req.headers.authorization || "").replace(/^Bearer /, "");
      if (token === s.key) s.access.set(token, { exp: Infinity, family: "key" });   // a key from the Geniffy app
      const a = s.access.get(token);
      if (!a || a.exp < Date.now() || s.ended) {
        return json(401, { error: "invalid_token" }, { "WWW-Authenticate": 'Bearer error="invalid_token"' });
      }
      const place = s.placeOf.get(a.family);
      if (place?.id && s.left.has(place.id)) {   // its person left the team: refused with why, as Geniffy does
        return json(403, { jsonrpc: "2.0", id: null, error: { code: -32001, message: gone(place),
                                                              data: { reason: "not_in_team", team: place } } });
      }
      const { id: rid, method, params } = JSON.parse(raw);
      // a zero byte or half an emoji anywhere in a call and it is refused whole, as Geniffy did before 3.12
      if (/(?<!\\)(?:\\\\)*\\u(?:0000|d[89a-f][0-9a-f]{2})/i.test(raw)) {
        return json(200, { jsonrpc: "2.0", id: rid, error: { code: -32603, message: "Something went wrong on Geniffy's side." } });
      }
      const ok = (result) => json(200, { jsonrpc: "2.0", id: rid, result });
      const toolResult = (data) => ok({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: false });
      if (method === "ping") return ok({});
      if (method === "tools/call") {
        if (s.down) return json(503, { error: "unavailable" });
        const { name, arguments: args } = params;
        s.into.push({ name, place: place?.id ?? null, project: args?.project });
        if (name === "profile") {
          return toolResult({ subject: null, lasting: [{ topic: "tools", value: "Prefers pnpm to npm." }],
                              current: [{ topic: "work", value: "Shipping the Claude Code plugin." }], memories: 12 });
        }
        if (name === "search") {
          return toolResult({ results: [
            { id: "memory:1", title: "x", url: "u", text: "The demo-app API is written in Go.", said_at: "2026-10-01T09:00:00Z",
              source: { title: "Claude Code: demo-app" } },
            { id: "memory:2", title: "y", url: "u", text: "Lunch is at one.", said_at: "2026-09-30T09:00:00Z",
              source: { title: "Call with Priya" } },
          ] });
        }
        if (name === "briefing" && args.turn && s.turn) {
          s.turns.push(args);
          return toolResult(s.turn(args));
        }
        if (name === "briefing" && s.briefing) {
          s.briefed.push(args);
          return toolResult(s.briefing);
        }
        if (name === "skills" || name === "check_skill" || name === "skill_outcome") {
          if (s.skills === null) return json(200, { jsonrpc: "2.0", id: rid, error: { code: -32602, message: "Unknown tool" } });
          if (name === "skill_outcome") {
            s.outcomes.push(args);
            return toolResult({ id: args.id, status: "current", helped: args.helped ? 1 : 0, failed: args.helped ? 0 : 1 });
          }
          if (name === "check_skill") {
            s.checked.push(args);
            return toolResult({ id: args.id, status: "current", review: args.ok ? "live" : "parked", missing: args.missing || [] });
          }
          const tried = s.attempts === null ? {} : { attempts: s.attempts };
          if (args.format === "agents_md") {   // 0.6: the project's AGENTS.md section, as a Geniffy 3.11 writes it
            s.listed.push(args);
            return toolResult({ skills: [], attempts: [], markdown: s.agentsMd });
          }
          if (args.error) {
            s.matched.push(args);
            const fits = (k) => !k.only || args.error.includes(k.only);
            return toolResult({ skills: s.skills.filter(fits), ...(tried.attempts ? { attempts: tried.attempts.filter(fits) } : {}) });
          }
          s.listed.push(args);
          return toolResult({ skills: s.skills, ...tried, ...(s.rules ? { rules: s.rules } : {}) });
        }
        if (name === "feedback") {
          if (s.refuseFeedback) return ok({ content: [{ type: "text", text: s.refuseFeedback }], isError: true });
          s.feedback.push(args);
          return toolResult({ received: true, id: s.feedback.length, kind: args.kind || "idea",
                              message: "Thank you. The Geniffy team reads every message, and you'll hear from us when it ships." });
        }
        if (name === "remember") {
          if (!s.scope.includes("memory:write")) return json(200, { jsonrpc: "2.0", id: rid, error: { code: -32602, message: "Unknown tool" } });
          if (s.slowMs) await new Promise((ok) => setTimeout(ok, s.slowMs));
          if (s.refuseAfter !== null && s.remembered.length >= s.refuseAfter) return json(503, { error: "unavailable" });
          s.remembered.push(args);
          return toolResult({ source: { id: "source:abc", title: args.title }, message: "Saved." });
        }
      }
      return json(200, { jsonrpc: "2.0", id: rid, error: { code: -32601, message: "Method not found" } });
    }
    json(404, { error: "not_found" });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, s, close: () => new Promise((ok) => server.close(ok)) };
}
