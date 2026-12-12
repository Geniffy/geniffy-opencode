// What never leaves this computer: keys, tokens, passwords and private keys, taken out of everything before it is sent.
// A secret is found in two ways:
//   by its own shape   sk-..., ghp_..., AKIA..., a private key, a password in a web address: wherever it is pasted
//   by its name        DB_PASSWORD=..., "apiKey": "...", --token ..., Authorization: Bearer ...: whatever it looks like
// What only talks about one stays as it is: a count (max_tokens=4096), a type (password: string), another name in the
// code (token = refreshToken), the place it is read from ($TOKEN, process.env.API_KEY, /run/secrets/token).
// Geniffy takes secrets out again on its side; this is the first of the two. The same file in every Geniffy add-on.
const GONE = "[secret removed]";

const SHAPES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  /\bgnf_(?:live|test|at|rt)_[A-Za-z0-9_-]{12,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{12,}/g,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bpypi-[A-Za-z0-9_-]{40,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\brzp_(?:live|test)_[A-Za-z0-9]{8,}/g,
  /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/g,
  /\bwhsec_[A-Za-z0-9+/=]{20,}/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g,
  /\b(?:hf_|GOCSPX-|ya29\.|dop_v1_|shp(?:at|ca|pa|ss)_|lin_api_|sbp_|sb_secret_|gsk_|xai-|phx_|pplx-|sntrys_|sntryu_|pscale_(?:tkn|pw)_)[A-Za-z0-9_-]{20,}/g,
  /\bhttps:\/\/(?:hooks\.slack\.com\/services|discord(?:app)?\.com\/api\/webhooks)\/[A-Za-z0-9_/-]{20,}/g,
];

// A name says "secret" when one of its words does, or ends with it: DB_PASSWORD, PGPASSWORD, stripeSecretKey, x-api-key.
// A tokenizer and a secretary do not
const SAYS = /(?:passw(?:or)?d|passcode|passphrase|pwd|secret|credential|token|(?:api|access|private|signing|encryption|auth|master|account|storage|shared)key)s?$/;
// and it is only about one when its last word is one of these: token_type, secretName, PASSWORD_RESET_URL
const ABOUT = new Set(("type types kind name names url urls uri path paths file files dir folder field fields endpoint hint length len size count counts " +
  "limit limits budget used usage cost rate bucket interval window timeout expiry expires expiration ttl at in on by header headers param params parameter " +
  "label placeholder input error errors message policy prefix suffix id ids arn version manager provider store storage service required valid invalid check " +
  "rotation scope scopes status state mode format source owner address symbol amount balance class schema ref rule rules strength visible reset help regex " +
  "pattern stdin index position offset").split(" "));
const wordsOf = (name) => name.split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/).filter(Boolean).map((w) => w.toLowerCase());

// the word of a name that says "secret", or -1
function secretAt(words) {
  let so = "";
  for (let i = 0; i < words.length; i++) {
    so += words[i];
    if (SAYS.test(so)) return i;
  }
  return -1;
}

// a value that is code or a stand-in: a type, a call, a variable it is read from, <your-key>, an open bracket
const CODE = /^(?:(?:string|number|boolean|unknown|undefined|null|none|true|false|object|bytes|secretstr|inherit)[\s,;)}\]|?]*$|(?:await|new|typeof|lambda|optional|str|union)\b|(?:process|import\.meta|os|env|self|this|config|settings|req|request|ctx|props|options|opts|args|params|data|body|user|session|response|res|result|secrets|vars|window)(?:\.|\[|\?\.)|\$|%\w+%|[<{[(]|id=|[A-Za-z_$][\w$.]*\()/i;
// a place on the disk
const PLACE = /^(?:~|\.{1,2}|[A-Za-z]:|\/(?:app|c|data|dev|etc|github|home|mnt|opt|private|proc|root|run|secrets|srv|tmp|Users|usr|var|Volumes|workspaces?))[\\/]/;

// Another name in the code, not a value: hashedPassword, refresh_token, TokenService. A random string breaks into crumbs.
function isName(value, password, sep) {
  const name = value.replace(/[\s,;:!?.)\]}]+$/, "");
  if (!/^[A-Za-z_$][A-Za-z_$.?]*$/.test(name)) return false;
  const parts = name.split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean);
  if (!parts.length || parts.some((p) => p.length > 15) || name.length < parts.length * 3) return false;
  if (secretAt(parts.map((p) => p.toLowerCase())) === parts.length - 1) return !password || /^[a-z_$]/.test(name);
  if (password) return parts.length > 1 && /^[a-z][A-Za-z.]*$/.test(name) && /[,;)\]}]\s*$/.test(value);
  return parts.length > 1 || /\s$/.test(sep);
}

const WORD = "passw(?:or)?d|passcode|passphrase|pwd|secret|credential|token|(?:api|access|private|signing|encryption|auth|master|account|storage|shared)[_-]?key";
// the name, then = or : or =>, then the value, in quotes or not. A quote may have backslashes before it: code inside a
// tool's JSON. Every repeat has an end, so a very long line stays quick
const NAMED = new RegExp(String.raw`(?<![A-Za-z0-9])([\w.-]{0,60}?(?:${WORD})[\w-]{0,40})(\\*["'\x60]?\]?\s{0,20}(?::=|=>|[:=])\s{0,20})` +
  String.raw`(?:(\\*["'\x60])((?:(?!\3)[^\n]){4,400}?)\3|([^\s"'\x60\\]{6,}))`, "gi");

function named(whole, name, sep, quote, quoted, bare) {
  const value = quoted ?? bare;
  const words = wordsOf(name), at = secretAt(words), last = words.length - 1;
  if (at < 0 || CODE.test(value) || PLACE.test(value)) return whole;
  // a secret's id is only its name, except Vault's secret_id, which opens the door
  if (at < last && ABOUT.has(words[last]) && !(words[last] === "id" && words[last - 1] === "secret")) return whole;
  const password = /pass|pwd/.test(words[at]);
  if (/tokens$/.test(words[at]) && /^\d/.test(value)) return whole;   // how many, not which
  if (quoted === undefined) {
    if (name !== name.toUpperCase() && isName(value, password, sep)) return whole;
  } else {
    if (/^(?:include|same-origin|omit)$/.test(quoted)) return whole;                            // fetch's credentials: "include"
    // words with spaces are a label ("Enter your password"), unless it is a passphrase or four groups of four letters
    if (/\s/.test(quoted) && words[at] !== "passphrase" && !/^[a-z]{4}(?: [a-z]{4}){3}$/.test(quoted)) return whole;
  }
  return `${name}${sep}${quote || ""}${GONE}${quote || ""}`;
}

// --password x, --api-key "x"
const FLAG = new RegExp(String.raw`(\s--?)([\w-]{0,40}(?:${WORD})[\w-]{0,20})(\s{1,4})(["']?)((?!-)[^\s"']{4,})\4`, "gi");
function flagged(whole, dash, name, gap, quote, value) {
  const words = wordsOf(name), at = secretAt(words);
  if (at < 0 || (at < words.length - 1 && ABOUT.has(words[words.length - 1])) || CODE.test(value) || PLACE.test(value) || /^\d+$/.test(value)) return whole;
  return `${dash}${name}${gap}${quote}${GONE}${quote}`;
}

// what stays, then the secret after it
const AFTER = [
  /(\bauthorization\\*["'`]?\s{0,8}[:=]\s{0,8}\\*["'`]?(?:(?:bearer|basic|token|digest)\s+)?)([^\s"'`$<{%[\\][^\s"'`\\]{7,})/gi,
  /(\bbearer\s+)([A-Za-z0-9._~+/=-]{16,})/gi,
  /(\b(?:set-)?cookie\\*["']?\s{0,8}:\s{0,8}\\*["']?)([\w.-]{1,80}=[^\n"'\\]{4,})/gi,
  /(\bX-Amz-(?:Signature|Credential|Security-Token)=)([^&\s"'[][^&\s"']+)/gi,
  /(\s(?:-u|--user)[ =]["']?(?!\d+:\d+\b)[^\s:"'$]{1,80}:)([^\s"'@$[][^\s"'@]{2,})/g,
  /(\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^\n|;&]{0,200}?\s-p)([^\s"'$[-][^\s"']{2,})/g,
  /(\bsshpass\s+-p\s*["']?|\bredis-cli\b[^\n|;&]{0,200}?\s-a\s+["']?)([^\s"'$[-][^\s"']{2,})/g,
  /(\b(?:password|identified\s+by)\s+')([^'\s[][^'\s]{2,})/gi,
  // "the password is hunter2": a value with a digit or a sign in it, so "the password is wrong" stays
  /(\b(?:password|passcode|passphrase|pin|otp)\s+is\s+["'`]?)((?=[^\s"'`]*[\d!@#$%^&*])[^\s"'`[][^\s"'`]{3,})/gi,
];
const IN_ADDRESS = /(:\/\/[^\s:/@"']{0,100}:)([^\s@/"'$<{[][^\s@/"']{2,})@/g;

export function scrub(text) {
  let out = String(text || "");
  for (const rx of SHAPES) out = out.replace(rx, GONE);
  out = out.replace(IN_ADDRESS, (_m, head) => `${head}${GONE}@`);
  for (const rx of AFTER) out = out.replace(rx, (m, head, value) => (CODE.test(value) || isName(value, false, " ") ? m : `${head}${GONE}`));
  return out.replace(FLAG, flagged).replace(NAMED, named);
}

// The same for every text in a value (a tool's input), so a secret is met as it was written and not as JSON.
export function scrubAll(value) {
  if (typeof value === "string") return scrub(value);
  if (Array.isArray(value)) return value.map(scrubAll);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubAll(v)]));
  return value;
}

// A file whose whole purpose is to hold secrets: that it was opened or changed is said, and never a line of it.
const SECRET_FILE = /(?:^|[\\/])(?:\.env(?:\.(?!example$|sample$|template$|dist$)[\w.-]+)?|\.envrc|\.npmrc|\.netrc|\.pypirc|\.pgpass|\.htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.json)?|secrets?\.(?:json|ya?ml|toml|env|txt)|run[\\/]secrets[\\/][^\\/]+|[^\\/]+\.(?:pem|key|p12|pfx|jks|keystore|tfvars))$/i;
export const holdsSecrets = (file) => SECRET_FILE.test(String(file || "").trim());

// A command that prints a secret by itself: the value of one variable, an entry of a password manager, a sign-in's
// token, the lines of a file that holds secrets. What it printed is never sent.
const VARIABLE = "\\w*(?:PASSW|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIAL)\\w*";
const PRINTS = [
  new RegExp(`\\b(?:echo|printf|write-output|write-host)\\b[^|;&\\n]*\\$(?:\\{|env:)?${VARIABLE}[^|;&\\n]*(?:$|[;&\\n]|\\|\\|)`, "i"),
  new RegExp(`\\bprintenv\\s+${VARIABLE}`, "i"),
  /\b(?:op (?:read|item get)|pass show|lpass show|bw get|chamber read|sops (?:-d|--decrypt|decrypt)|ansible-vault view|secret-tool lookup|security find-(?:generic|internet)-password|npm token create|gh auth token|heroku config|docker secret inspect)\b/i,
  /\b(?:vault (?:kv get|read|token create)|doppler secrets|infisical secrets|kubectl get secrets?)\b/i,
  /\bgcloud (?:auth (?:application-default )?print-[\w-]+-token|secrets versions access)\b/i,
  /\baz (?:account get-access-token|keyvault secret show)\b/i,
  /\baws (?:secretsmanager get-secret-value|ssm get-parameters?|configure (?:get|export-credentials)|ecr get-login-password|sts (?:get-session-token|assume-role))\b/i,
];
const READS = /^(?:(?:cat|less|more|head|tail|type|bat|nl|strings|xxd|base64|grep|egrep|rg|sed|awk|jq|get-content|gc)|git (?:show|diff|log|blame|grep|cat-file))$/i;

export function printsSecrets(command) {
  const line = String(command || "").slice(0, 20_000);
  if (PRINTS.some((rx) => rx.test(line))) return true;
  return line.split(/[|;&\n]+/).some((part) => {
    const words = part.trim().replace(/^(?:sudo|time)\s+/, "").split(/\s+/).map((w) => w.replace(/^["'<]+|["']+$/g, ""));
    return READS.test(words[0] === "git" ? `git ${words[1]}` : words[0]) && words.slice(1).some((w) => holdsSecrets(w.replace(/^[\w./-]+:(?=.)/, "")));
  });
}
