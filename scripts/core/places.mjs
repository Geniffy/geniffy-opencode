// Where an agent's sessions are saved: the person's own memory (Personal) or a team's. This computer keeps one sign-in
// for each place, and each repository saves into one of them. The same file in every Geniffy add-on.
//
// A sign-in reaches the one place chosen on Geniffy's approval screen, which its tokens' answers name (geniffy_place;
// a Geniffy from before teams names none, and everything there is Personal). Personal's sign-in is credentials.json,
// where it was before teams; each team's is places/<team>.json. Signing in to a place again replaces its sign-in.
//
// Each repository saves into one place, kept in projects.json, so its sessions never go two ways:
//   1. the place chosen when signing in from it;
//   2. else, the first time it is used: the place chosen for the other repositories of its owner (github.com/acme),
//      when they all went the same way; else Personal when this computer is signed in to it, else this computer's
//      only place. Signed in to more than one team and not to Personal, nothing is guessed: the repository waits
//      until a place is chosen in it.
// It keeps that place from then on, so a later sign-in never moves it unseen. Choosing a place for a repository moves
// the others of its owner that never had one chosen, when no other was chosen for elsewhere, and says which. A
// repository is its git root, a worktree's being the repository it was made from; a folder outside git is its own.
//
// A team's sign-in that Geniffy ends (its person left the team, or its agent was disconnected) is deleted here. The
// repositories that saved into it save nowhere until a place is chosen for them again, and the person is told once.
import fs from "node:fs";
import path from "node:path";
import { alone, read, remove, write } from "./files.mjs";

export const PERSONAL = "Personal";
const TEAM = /^t_[a-z0-9]{6,40}$/;
const MOST = 1000;   // repositories remembered: the ones placed longest ago are let go first

const now = () => new Date().toISOString();

// A place as a token's answer names it: { id: a team's id, or null for Personal, name }.
export function placeFrom(said) {
  const id = said && typeof said === "object" && TEAM.test(String(said.id || "")) ? String(said.id) : null;
  return { id, name: id ? String(said.name || "A team").replace(/\s+/g, " ").trim().slice(0, 100) || "A team" : PERSONAL };
}

// ── repositories ─────────────────────────────────────────────────────────────────────────────────────────
// The repository a folder belongs to: the git root above it, a linked worktree's being the repository it was made from
// (Claude Code puts its own in app/.claude/worktrees/brave-fox). Found on disk, nothing run; a folder outside git is
// its own.
export function repoOf(dir) {
  const start = path.resolve(dir || process.cwd());
  for (let at = start; ;) {
    let git = null;
    try {
      git = fs.statSync(path.join(at, ".git"));
    } catch {}
    if (git) return git.isFile() ? (madeFrom(at) || at) : at;
    const up = path.dirname(at);
    if (up === at) return start;
    at = up;
  }
}

// a linked worktree's .git is a file that says where the repository is: "gitdir: /work/app/.git/worktrees/brave-fox"
function madeFrom(dir) {
  try {
    const m = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(fs.readFileSync(path.join(dir, ".git"), "utf8"));
    return m && path.resolve(dir, m[1]);
  } catch {
    return null;
  }
}

// Who a repository belongs to, as its origin remote says: "github.com/acme". Read from its git config; a user, token
// or password in the address is never kept. null: no remote, or one on this computer.
export function ownerOf(root) {
  let config;
  try {
    let gitdir = path.join(root, ".git");
    if (fs.statSync(gitdir).isFile()) {   // a submodule's: "gitdir: ../.git/modules/x"
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(gitdir, "utf8"));
      if (!m) return null;
      gitdir = path.resolve(root, m[1].trim());
    }
    config = fs.readFileSync(path.join(gitdir, "config"), "utf8");
  } catch {
    return null;
  }
  const section = /^\s*\[remote\s+"origin"\]\s*$([\s\S]*?)(?=^\s*\[|(?![\s\S]))/m.exec(config);
  const url = section && /^\s*url\s*=\s*(.+?)\s*$/m.exec(section[1]);
  return url ? ownerFrom(url[1]) : null;
}

// "https://x:secret@github.com/acme/app.git", "git@github.com:acme/app.git", "ssh://git@host:22/acme/app" → host/owner
export function ownerFrom(url) {
  const s = String(url || "").trim();
  let host, rest;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.protocol === "file:") return null;
      [host, rest] = [u.hostname, u.pathname];
    } catch {
      return null;
    }
  } else {
    const scp = /^(?:[^@/\s]+@)?([^:/\\\s]{2,}):(?!\/\/)(.+)$/.exec(s);   // user@host:owner/name, never C:\code
    if (!scp) return null;
    [, host, rest] = scp;
  }
  const parts = rest.split("/").filter(Boolean);
  if (/^ssh\.dev\.azure\.com$/i.test(host) && parts[0] === "v3") parts.shift();
  if (!host || parts.length < 2) return null;
  let owner = parts[0];
  try {
    owner = decodeURIComponent(owner);
  } catch {}
  return `${host.toLowerCase()}/${owner.toLowerCase()}`;
}

// ── this computer's sign-ins and repositories ────────────────────────────────────────────────────────────────
export function placesIn(home) {
  const at = (...p) => path.join(home, ...p);
  const PROJECTS = at("projects.json"), LOCK = at("locks", "projects");
  const fileOf = (id) => (id ? at("places", `${id}.json`) : at("credentials.json"));
  const signedIn = (c) => Boolean(c && (c.refresh_token || c.access_token));
  // a repository as projects.json knows it: the same folder reached another way is the same one
  const keyOf = (root) => {
    let k = root;
    try {
      k = fs.realpathSync.native(root);
    } catch {}
    k = k.replace(/\\/g, "/");
    return process.platform === "win32" ? k.toLowerCase() : k;
  };

  // Every sign-in this computer keeps, Personal's first: { id, name, file, known }. known: false for a sign-in kept
  // by an add-on from before teams, which says where it saves at its next refresh; until then it counts as Personal.
  function signIns() {
    const out = [];
    const own = read(fileOf(null));
    if (signedIn(own)) {
      const p = own.place ? placeFrom(own.place) : { id: null, name: PERSONAL };
      if (!p.id) out.push({ id: null, name: PERSONAL, file: fileOf(null), known: Boolean(own.place) });
    }
    let names = [];
    try {
      names = fs.readdirSync(at("places")).sort();
    } catch {}
    for (const f of names) {
      const id = f.replace(/\.json$/, "");
      if (!f.endsWith(".json") || !TEAM.test(id)) continue;
      const c = read(fileOf(id));
      if (signedIn(c)) out.push({ id, name: placeFrom({ id, name: c.place?.name }).name, file: fileOf(id), known: true });
    }
    return out;
  }

  const load = () => {
    const p = read(PROJECTS);
    return { repos: p && typeof p.repos === "object" && p.repos ? p.repos : {},
             ended: p && typeof p.ended === "object" && p.ended ? p.ended : {} };
  };
  const change = (fn) => alone(LOCK, () => {
    const p = load();
    const out = fn(p);
    const keys = Object.keys(p.repos);
    if (keys.length > MOST) {
      keys.sort((a, b) => String(p.repos[a].at).localeCompare(String(p.repos[b].at)));
      for (const k of keys.slice(0, keys.length - MOST)) delete p.repos[k];
    }
    write(PROJECTS, p);
    return out;
  });

  // Where a folder's sessions are saved, with the sign-in to use:
  //   { id, name, file, how, root, owner, first }  how: "chosen" (chosen in it), "kept" (where it went before),
  //       "owner" (where its owner's other repositories go), "personal", or "only" (this computer's one place).
  //       first: the folder was given its place just now, the first time it was used.
  //   { file: null, why }  why: "out" (signed out), "gone" (it saves into a place, named, this computer is no longer
  //       signed in to), or "choose" (signed in to more than one team and not to Personal, and nothing chosen in it).
  // pin: keep the place worked out for next time. place: { id, name } in place of the folder's, for a save made
  // earlier, which goes where its session went.
  function whereSaves(dir, { pin = false, place } = {}) {
    const all = signIns();
    if (!all.length) return { file: null, why: "out" };
    const of = (id) => all.find((s) => s.id === (id || null));
    if (place) {
      const s = of(place.id);
      return s ? { ...s, how: "kept" } : { file: null, why: "gone", ...placeFrom(place) };
    }
    const root = repoOf(dir), key = keyOf(root), known = load();
    const mine = known.repos[key];
    if (mine) {
      const s = of(mine.place);
      return s ? { ...s, how: mine.chose ? "chosen" : "kept", root, owner: mine.owner || null }
        : { file: null, why: "gone", id: mine.place || null, name: mine.place ? mine.name || "A team" : PERSONAL, root };
    }
    const owner = ownerOf(root);
    let s = null, how = null;
    const chosen = owner ? onePlace(known.repos, owner) : undefined;
    if (chosen !== undefined && of(chosen)) [s, how] = [of(chosen), "owner"];
    if (!s) {
      const teams = all.filter((x) => x.id);
      if (of(null)) [s, how] = [of(null), "personal"];
      else if (teams.length === 1) [s, how] = [teams[0], "only"];
      else return { file: null, why: "choose", names: teams.map((t) => t.name), root, owner };
    }
    const first = pin && s.known && change((p) => {
      if (p.repos[key]) return false;   // placed meanwhile by another hook
      p.repos[key] = { place: s.id, name: s.name, owner, folder: path.basename(root), chose: false, at: now() };
      return true;
    });
    return { ...s, how, root, owner, first: Boolean(first) };
  }

  // The one place every repository of this owner was chosen for (null: Personal); undefined when none was, or they
  // went different ways.
  function onePlace(repos, owner) {
    const chosen = new Set(Object.values(repos).filter((r) => r.owner === owner && r.chose).map((r) => r.place || null));
    return chosen.size === 1 ? [...chosen][0] : undefined;
  }

  // A place chosen for a folder, as signing in from it does: kept for its repository, and for the other repositories
  // of its owner on this computer that never had one chosen, while every one chosen for that owner went there too.
  // { root, owner, moved: the folders that moved with it }.
  function choose(dir, place) {
    const root = repoOf(dir), key = keyOf(root), owner = ownerOf(root), p0 = placeFrom(place);
    return change((p) => {
      p.repos[key] = { place: p0.id, name: p0.name, owner, folder: path.basename(root), chose: true, at: now() };
      const moved = [];
      const follow = owner && onePlace(p.repos, owner) === p0.id;
      for (const [k, r] of Object.entries(p.repos)) {
        if (follow && k !== key && r.owner === owner && !r.chose && (r.place || null) !== p0.id) {
          Object.assign(r, { place: p0.id, name: p0.name, at: now() });
          moved.push(r.folder || path.basename(k));
        }
      }
      return { root, owner, moved: moved.sort() };
    });
  }

  // A new sign-in, kept for its place in place of the one kept for it before, which is returned for it to be ended
  // at Geniffy (null: none, or the same).
  function keep(creds, place) {
    const p = placeFrom(place), file = fileOf(p.id);
    const before = read(file);
    write(file, { ...creds, place: p });
    if (p.id && load().ended[p.id]) change((q) => void delete q.ended[p.id]);
    return signedIn(before) && before.refresh_token !== creds.refresh_token ? before : null;
  }

  // A sign-in refreshed: written back, or moved to its place's file when Geniffy's answer says it reaches another
  // place than the file it was in (one an add-on from before teams kept as credentials.json). The file it is in now.
  function rewrite(from, creds, place) {
    const p = placeFrom(place), file = fileOf(p.id);
    write(file, { ...creds, place: p });
    if (file !== from) remove(from);
    return file;
  }

  // A sign-in Geniffy ended, deleted here. A team's is said once (ended()): why, in Geniffy's words when it gave them.
  function drop(signIn, why) {
    remove(signIn.file);
    if (signIn.id) {
      change((p) => {
        p.ended[signIn.id] = { name: signIn.name, why: why ? String(why).slice(0, 300) : null, at: now() };
      });
    }
  }

  // The team sign-ins that ended since this was last asked, each said once: [{ name, why }].
  function ended() {
    if (!Object.keys(load().ended).length) return [];
    return change((p) => {
      const out = Object.values(p.ended);
      p.ended = {};
      return out;
    });
  }

  // Signing out: every sign-in and every repository's place forgotten here.
  function forget() {
    for (const s of signIns()) remove(s.file);
    remove(at("places"));
    remove(PROJECTS);
  }

  return { fileOf, signIns, whereSaves, choose, keep, rewrite, drop, ended, forget };
}
