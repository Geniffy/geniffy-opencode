// Signs this computer in to Geniffy in the browser: the same sign-in Claude.ai and ChatGPT use (OAuth with
// PKCE), answered by a short-lived listener on 127.0.0.1. Nothing to copy, and no key to keep.
// Someone in a team chooses on Geniffy's approval screen where the sign-in saves, Personal or the team. The folder it was
// started from saves there from now on, with the other repositories of its owner that never had a place chosen
// (places.mjs), and the sign-in kept for that place before is ended at Geniffy: one for each place, never two.
import { randomBytes } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { MCP_URL, SCOPES, discover, fetchWithin, listed, pkce, placeName, places } from "./lib.mjs";
import { placeFrom } from "./places.mjs";
import { TOOL_NAME } from "./tool.mjs";

const WAIT_MS = Number(process.env.GENIFFY_LOGIN_WAIT_MS) || 5 * 60_000; // tests wait less

export function openBrowser(url) {
  const [cmd, args] = process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
    : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
  } catch {}
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (title, line) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title}</title><body style="font:16px/1.5 system-ui,sans-serif;background:#fafaf8;color:#1a1814;display:grid;place-items:center;min-height:90vh;margin:0">
<main style="max-width:26rem;padding:2rem"><h1 style="font-size:1.4rem;margin:0 0 .5rem">${title}</h1><p style="margin:0;color:#5e574c">${line}</p></main>`;

// Resolves to { ok, message, scope, place }: never throws, so a hook or a tool can report what happened as it is.
// `onUrl` hears the address to open, for a caller that shows it before the browser does. dir: the folder it was started
// from, which saves into the place chosen.
export async function signIn({ onUrl = () => {}, browser = !process.env.GENIFFY_NO_BROWSER, dir = null } = {}) {
  let meta;
  try {
    meta = await discover();
  } catch (err) {
    return { ok: false, message: err.message };
  }

  const server = http.createServer();
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
  const finish = (result) => {
    server.close();
    return result;
  };

  const registered = await fetchWithin(meta.registration_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: `Geniffy for ${TOOL_NAME}`, redirect_uris: [redirectUri],
                           grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
                           token_endpoint_auth_method: "none", scope: SCOPES }),
  }, 10000).catch(() => null);
  if (!registered?.ok) return finish({ ok: false, message: "Couldn't start the sign-in with Geniffy. Try again in a moment." });
  const { client_id: clientId } = await registered.json();

  const { verifier, challenge } = pkce();
  const expected = randomBytes(16).toString("base64url");
  const url = `${meta.authorization_endpoint}?${new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: SCOPES, state: expected,
    code_challenge: challenge, code_challenge_method: "S256", resource: MCP_URL,
  })}`;
  onUrl(url);
  if (browser) openBrowser(url);

  // The browser's page is answered once the sign-in is done, so it says how it ended, and where this folder saves.
  let taken = false;
  const answer = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), WAIT_MS);
    server.on("request", (req, res) => {
      const q = new URL(req.url, redirectUri).searchParams;
      if (taken || !req.url.startsWith("/callback") || q.get("state") !== expected) {
        res.writeHead(404).end();
        return;
      }
      taken = true;
      clearTimeout(timer);
      resolve({ q, res });
    });
  });

  if (!answer) return finish({ ok: false, message: "The sign-in timed out. Try again." });
  const { q, res } = answer;
  const shown = (ok, line) => res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    .end(ok ? page("Connected", line) : page("Not connected", line));
  const failed = (message, line = "Nothing was shared. You can close this tab.") => {
    shown(false, line);
    return finish({ ok: false, message });
  };
  if (q.get("error")) {
    return failed(q.get("error") === "access_denied" ? "You chose not to connect, so nothing was shared."
      : `Geniffy didn't connect: ${q.get("error_description") || q.get("error")}.`);
  }
  if (q.get("iss") && q.get("iss") !== meta.issuer) return failed("The sign-in answer came from the wrong place, so it was ignored.");

  const exchanged = q.get("code") ? await fetchWithin(meta.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: redirectUri,
                                client_id: clientId, code_verifier: verifier, resource: MCP_URL }),
  }, 10000).catch(() => null) : null;
  const tokens = exchanged ? await exchanged.json().catch(() => ({})) : {};
  if (!exchanged?.ok || !tokens.access_token) {
    return failed("Geniffy didn't finish the sign-in. Try again.", `Geniffy didn't finish the sign-in, so nothing was shared. Try again from ${TOOL_NAME}.`);
  }

  // Kept for the place chosen on Geniffy's approval screen, which this folder saves into from now on.
  const scope = tokens.scope || SCOPES, place = placeFrom(tokens.geniffy_place);
  const before = places.keep({
    issuer: meta.issuer, client_id: clientId, access_token: tokens.access_token, refresh_token: tokens.refresh_token,
    expires_at: Date.now() + (tokens.expires_in || 3600) * 1000, scope, signed_in_at: new Date().toISOString(),
  }, place);
  const chosen = dir ? places.choose(dir, place) : null;
  const all = places.signIns().map(placeName), named = Boolean(place.id) || all.length > 1;
  const others = chosen?.moved.length ? ` So do your other ${chosen.owner} repositories on this computer: ${listed(chosen.moved)}.` : "";
  shown(true, !named ? `Your Geniffy memory is connected to ${TOOL_NAME}. You can close this tab.`
    : `${esc(TOOL_NAME)} is connected to ${esc(placeName(place))}${place.id ? "'s Geniffy memory" : ", your own Geniffy memory"}` +
      (chosen ? `: chats in ${esc(path.basename(chosen.root))} save there.${esc(others)}` : ".") + " You can close this tab.");
  if (before?.refresh_token && meta.revocation_endpoint) {
    await fetchWithin(meta.revocation_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: before.refresh_token, token_type_hint: "refresh_token", client_id: before.client_id }),
    }, 8000).catch(() => null);
  }
  const lines = [scope.includes("memory:write")
    ? `Signed in to Geniffy. New chats in ${TOOL_NAME} start with what Geniffy remembers, and what you discuss is saved as you go.`
    : `Signed in to Geniffy, reading only: new chats start with what Geniffy remembers, and nothing is saved.`];
  if (named) {
    lines.push(chosen ? `This folder saves into ${placeName(place)}.${others}` : `This sign-in saves into ${placeName(place)}.`);
    if (all.length > 1) lines.push(`Signed in on this computer to ${listed(all)}.`);
  }
  return finish({ ok: true, scope, place, message: lines.join("\n") });
}
