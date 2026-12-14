/**
 * Secret Shield (ADR 0011): finds credentials (secret), personal (pii), financial (pfi) and health (phi)
 * data in text with local rules only, and swaps each value for a placeholder before the model reads it.
 * No model call. Rules with a weak shape count only with a label word before the value or a checksum.
 * Rules are written to leave code alone: `password = getPassword()` or `token: string` is not a value.
 */

export type Category = 'secret' | 'pii' | 'pfi' | 'phi'
export const CATEGORIES: readonly Category[] = ['secret', 'pii', 'pfi', 'phi']
export type Find = { value: string; kind: string; category: Category }
export type CustomPattern = { name: string; pattern: string }
export type ShieldSettings = {
  enabled: boolean
  categories: Record<Category, boolean>
  onError: 'block' | 'allow'
  pastedRules: boolean
  customPatterns: CustomPattern[]
}
export const DEFAULT_SHIELD: ShieldSettings = {
  enabled: true,
  categories: { secret: true, pii: true, pfi: true, phi: true },
  onError: 'block',
  pastedRules: true,
  customPatterns: [],
}

/** The placeholder the model reads: `⟦secret:<kind>#<ref>⟧`. */
export const PLACEHOLDER = /⟦secret:([a-z0-9_]{1,40})#(s?\d{1,6})⟧/g
export const placeholder = (kind: string, ref: string) => `⟦secret:${kind}#${ref}⟧`
export const hasPlaceholder = (text: string) => text.includes('⟦secret:')

type Rule = { kind: string; category: Category; re: RegExp; group?: number; check?: (v: string) => boolean }

const digits = (v: string) => v.replace(/\D/g, '')
const hasDigit = (v: string) => /\d/.test(v)
const notRepeated = (v: string) => !/^(\d)\1+$/.test(digits(v))

// ---------- checksums ----------
const VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]]
const VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]]
/** Verhoeff checksum (Aadhaar). */
export function verhoeff(v: string): boolean {
  const d = digits(v).split('').reverse().map(Number)
  let c = 0
  for (let i = 0; i < d.length; i++) c = VD[c]![VP[i % 8]![d[i]!]!]!
  return d.length > 0 && c === 0
}
/** Luhn checksum (cards, Canada SIN, NPI). */
export function luhn(v: string): boolean {
  const d = digits(v)
  let sum = 0
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i])
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9 }
    sum += n
  }
  return d.length > 0 && sum % 10 === 0
}
function ibanOk(v: string): boolean {
  const s = v.replace(/\s/g, '').toUpperCase()
  if (s.length < 15 || s.length > 34) return false
  const r = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (ch) => String(ch.charCodeAt(0) - 55))
  let m = 0
  for (const ch of r) m = (m * 10 + Number(ch)) % 97
  return m === 1
}
function nhsOk(v: string): boolean {
  const d = digits(v)
  if (d.length !== 10) return false
  let sum = 0
  for (let i = 0; i < 9; i++) sum += Number(d[i]) * (10 - i)
  const c = 11 - (sum % 11)
  return c !== 10 && (c === 11 ? 0 : c) === Number(d[9])
}
function abaOk(v: string): boolean {
  const d = digits(v).split('').map(Number)
  if (d.length !== 9) return false
  return (3 * (d[0]! + d[3]! + d[6]!) + 7 * (d[1]! + d[4]! + d[7]!) + (d[2]! + d[5]! + d[8]!)) % 10 === 0
}
function ssnOk(v: string): boolean {
  const [a = '', g = '', s = ''] = v.split('-')
  return a !== '000' && a !== '666' && !a.startsWith('9') && g !== '00' && s !== '0000'
}
function publicIp(v: string): boolean {
  const p = v.split('.').map(Number)
  if (p.some((n) => n > 255) || p.every((n) => n < 10)) return false
  const [a = 0, b = 0] = p
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127))
}
/** Card numbers: known issuer prefixes and lengths, Luhn, not one digit repeated. */
function cardOk(v: string): boolean {
  const d = digits(v)
  if (!luhn(d) || !notRepeated(d)) return false
  const n = d.length
  return (
    (/^4/.test(d) && (n === 13 || n === 16 || n === 19)) ||
    (/^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/.test(d) && n === 16) ||
    (/^3[47]/.test(d) && n === 15) ||
    (/^(6011|65|64[4-9])/.test(d) && n >= 16 && n <= 19) ||
    (/^35(2[89]|[3-8]\d)/.test(d) && n >= 16 && n <= 19) ||
    (/^(60|65|81|82|508)/.test(d) && n === 16) ||
    (/^3(0[0-5]|[689])/.test(d) && n >= 14 && n <= 19)
  )
}

/** A label, matched without regard to case, while the value after it keeps its own case rules. */
function ci(words: string): string {
  return words.replace(/[a-z]/gi, (ch) => `[${ch.toLowerCase()}${ch.toUpperCase()}]`)
}
/**
 * `<label> [no|number|id] [:#=-] <value>`. A separator or a number word is required between them, unless
 * `loose`: for a label and value specific enough to stand with a space between ("expiry 09/29").
 */
function labelled(words: string, value: string, loose = false): RegExp {
  const sep = `(?:\\s*(?:${ci('no')}\\.?|${ci('number')}|${ci('num')}|${ci('id')})\\s*[:#=-]?|\\s*[:#=-]${loose ? '|\\s' : ''})`
  return new RegExp(`(?<![A-Za-z])(?:${ci(words)})${sep}\\s*(${value})(?![A-Za-z0-9])`, 'g')
}

/** `label - value`, `label: value`, `label = value` or `label is value`, the label matched case-insensitively. */
function proseLabel(words: string): RegExp {
  return new RegExp(`(?<![\\w.$\u27e6])(?:${words})(?:[ \\t]+[-\u2013\u2014]+[ \\t]+|[ \\t]*[:=][ \\t]*|[ \\t]+is[ \\t]+)["'\`]?([^\\s"'\`,;]{5,}[^\\s"'\`,;.!?:])["'\`]?`, 'gi')
}

/** A value that reads as a credential rather than a word, a reference or code. */
function looksLikeCredential(v: string): boolean {
  if (/[(){};<>]|=>|^\$|\.\w+\(|^[A-Za-z_$][\w$]*(?:\.[\w$]+)+$/.test(v) || NOT_A_VALUE.test(v)) return false
  // A path or a URL is where something is, not a credential (`PWD=/Users/me`). Nor is a bracketed word.
  if (/^[[(]/.test(v)) return false
  if (/^(?:[/~]|\.\.?\/|[A-Za-z]:\\|[a-z][a-z0-9+.-]*:\/\/)/i.test(v)) return false
  return /\d/.test(v) || /[^A-Za-z0-9]/.test(v) || (/[a-z]/.test(v) && /[A-Z]/.test(v.slice(1)))
}

// ---------- credentials, by shape ----------
const SECRET_SHAPES: Rule[] = [
  { kind: 'private_key', category: 'secret', re: /-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY( BLOCK)?-----/g },
  { kind: 'anthropic_key', category: 'secret', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { kind: 'openai_key', category: 'secret', re: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g },
  { kind: 'stripe_key', category: 'secret', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { kind: 'stripe_webhook_secret', category: 'secret', re: /\bwhsec_[A-Za-z0-9]{24,}/g },
  { kind: 'razorpay_key', category: 'secret', re: /\brzp_(?:live|test)_[A-Za-z0-9]{14,}/g },
  { kind: 'github_token', category: 'secret', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g },
  { kind: 'gitlab_token', category: 'secret', re: /\bgl(?:pat|dt|rt|ptt|ft|cbt|imt|agent)-[A-Za-z0-9_-]{20,}/g },
  { kind: 'bitbucket_token', category: 'secret', re: /\bATBB[A-Za-z0-9_=.-]{24,}/g },
  { kind: 'atlassian_token', category: 'secret', re: /\bATATT3[A-Za-z0-9_=-]{60,}/g },
  { kind: 'aws_access_key', category: 'secret', re: /\b(?:AKIA|ASIA|ABIA|ACCA|AGPA|AIDA|AROA|ANPA|ANVA|APKA)[0-9A-Z]{16}\b/g },
  { kind: 'aws_secret_key', category: 'secret', re: /aws.{0,20}?(?:secret|key).{0,20}?['"=:\s]([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/gi, group: 1 },
  { kind: 'google_api_key', category: 'secret', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: 'google_oauth_secret', category: 'secret', re: /\bGOCSPX-[A-Za-z0-9_-]{28}\b/g },
  { kind: 'google_oauth_token', category: 'secret', re: /\bya29\.[A-Za-z0-9_-]{20,}/g },
  { kind: 'azure_connection_key', category: 'secret', re: /;\s*(?:AccountKey|SharedAccessKey|SharedAccessSignature|Password|Pwd)=([^;"'\s]{6,})/g, group: 1 },
  { kind: 'slack_token', category: 'secret', re: /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g },
  { kind: 'slack_webhook', category: 'secret', re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]{20,}/g },
  { kind: 'discord_webhook', category: 'secret', re: /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{30,}/g },
  { kind: 'telegram_bot_token', category: 'secret', re: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/g },
  { kind: 'twilio_key', category: 'secret', re: /\bSK[0-9a-f]{32}\b/g },
  { kind: 'sendgrid_key', category: 'secret', re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g },
  { kind: 'mailgun_key', category: 'secret', re: /\bkey-[0-9a-f]{32}\b/g },
  { kind: 'mailchimp_key', category: 'secret', re: /\b[0-9a-f]{32}-us\d{1,2}\b/g },
  { kind: 'npm_token', category: 'secret', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { kind: 'pypi_token', category: 'secret', re: /\bpypi-AgE[A-Za-z0-9_-]{50,}/g },
  { kind: 'docker_token', category: 'secret', re: /\bdckr_pat_[A-Za-z0-9_-]{20,}/g },
  { kind: 'huggingface_token', category: 'secret', re: /\bhf_[A-Za-z]{34,}\b/g },
  { kind: 'groq_key', category: 'secret', re: /\bgsk_[A-Za-z0-9]{40,}\b/g },
  { kind: 'replicate_token', category: 'secret', re: /\br8_[A-Za-z0-9]{37}\b/g },
  { kind: 'xai_key', category: 'secret', re: /\bxai-[A-Za-z0-9]{40,}\b/g },
  { kind: 'perplexity_key', category: 'secret', re: /\bpplx-[A-Za-z0-9]{40,}\b/g },
  { kind: 'shopify_token', category: 'secret', re: /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g },
  { kind: 'square_token', category: 'secret', re: /\bsq0(?:atp|csp)-[A-Za-z0-9_-]{22,43}\b/g },
  { kind: 'digitalocean_token', category: 'secret', re: /\bdo[opr]_v1_[a-f0-9]{64}\b/g },
  { kind: 'databricks_token', category: 'secret', re: /\bdapi[a-f0-9]{32}(?:-\d)?\b/g },
  { kind: 'linear_key', category: 'secret', re: /\blin_api_[A-Za-z0-9]{40}\b/g },
  { kind: 'notion_token', category: 'secret', re: /\b(?:secret_[A-Za-z0-9]{43}|ntn_[A-Za-z0-9]{40,})\b/g },
  { kind: 'doppler_token', category: 'secret', re: /\bdp\.(?:pt|st|sa|ct|scim|audit)\.[A-Za-z0-9]{40,}\b/g },
  { kind: 'vault_token', category: 'secret', re: /\bhvs\.[A-Za-z0-9_-]{24,}\b/g },
  { kind: 'mapbox_token', category: 'secret', re: /\bsk\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g },
  { kind: 'jwt', category: 'secret', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { kind: 'sentry_dsn', category: 'secret', re: /https:\/\/[0-9a-f]{32}@[a-z0-9.-]*sentry\.io\/\d+/g },
  { kind: 'bearer_token', category: 'secret', re: /\b(?:Authorization|Proxy-Authorization)\s*[:=]\s*["']?(?:Bearer|Token|Basic)\s+([A-Za-z0-9._~+/=-]{12,})/gi, group: 1 },
  { kind: 'cli_password', category: 'secret', re: /(?:^|\s)(?:--password|--passwd|--token|--api-key|--secret)[=\s]+["']?([^\s"'$][^\s"']{3,})/gi, group: 1 },
  // Prose and notes: "Password - x", "password: x", "pwd = x", "the API key is x". The value must look like a
  // credential (a digit or a symbol, or mixed case), so "token is valid" or "password - required" are left alone.
  {
    kind: 'password', category: 'secret',
    re: proseLabel('pass(?:word|wd|code|phrase)?|pwd|pin'),
    group: 1, check: looksLikeCredential,
  },
  // The same for keys and tokens, where a bare number is a count ("token: 4096"), not a credential.
  {
    kind: 'secret', category: 'secret',
    re: proseLabel('api[\\s_-]?key|secret(?:[\\s_-]?key)?|access[\\s_-]?token|auth[\\s_-]?token|token'),
    group: 1, check: (v) => looksLikeCredential(v) && !/^\d+$/.test(v),
  },
  { kind: 'url_password', category: 'secret', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/$][^\s@/]*)@/gi, group: 1 },
  { kind: 'crypto_private_key', category: 'secret', re: /(?:private[\s_-]?key|secret[\s_-]?key)\W{0,5}((?:0x)?[a-fA-F0-9]{64})\b/gi, group: 1 },
]

// A key name whose value is a credential: the name ends in one of these words.
const SECRET_NAME = /(?:secret|password|passwd|(?:^|_)pwd|passphrase|token|api_?key|apikey|private_?key|secret_?key|access_?key(?:_id)?|auth_?key|app_?key|hmac_?key|license_?key|master_?key|encryption_?key|signing_?key|client_?secret|dsn|credentials?|salt|pepper)$/i
const NOT_SECRET_NAMES = new Set(['PWD', 'OLDPWD'])
// Values that are not secrets: references, placeholders, flags, type names and fetch options.
const NOT_A_VALUE = /^(?:\$|%|\{\{|<.*>$|\*+$|x{3,}$|true$|false$|null$|nil$|none$|undefined$|yes$|no$|on$|off$|string$|number$|boolean$|any$|unknown$|object$|required$|optional$|include$|omit$|same-origin$|redacted$|\[redacted\]$|changeme$|your[-_])/i
// A value that reads as code rather than data.
const CODE_LIKE = /[(){};]|^[A-Za-z_$][\w$]*(?:\.[\w$]+)+$|=>|\bprocess\.env\b|\bos\.environ\b/

function unquote(v: string): string {
  const t = v.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1)
  return t.replace(/\s+#.*$/, '').trim()
}
const isQuoted = (v: string) => /^\s*(["']).*\1\s*,?\s*$/.test(v)
const isEnvName = (n: string) => /^[A-Z][A-Z0-9_]*$/.test(n)

// ---------- personal, financial and health data ----------
const DATA_RULES: Rule[] = [
  // PII, global
  {
    kind: 'email', category: 'pii', re: /(?<![\w.%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
    check: (v) => !/^(?:git|no-?reply|noreply|do-?not-?reply|mailer-daemon)@|@(?:example\.(?:com|org|net)|users\.noreply\.github\.com|[^@]*\.(?:local|test|invalid|localhost|example))$/i.test(v),
  },
  { kind: 'phone', category: 'pii', re: /(?<![\w+])\+[1-9]\d{0,2}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,5}){2,4}(?!\d)/g, check: (v) => digits(v).length >= 8 && digits(v).length <= 15 },
  { kind: 'phone_in', category: 'pii', re: /(?<![\w+.:/-])0?[6-9]\d{4}[\s-]?\d{5}(?![\w.:/-])/g, check: notRepeated },
  { kind: 'ip_address', category: 'pii', re: /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g, check: publicIp },
  { kind: 'ipv6_address', category: 'pii', re: /\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b/gi },
  { kind: 'date_of_birth', category: 'pii', re: labelled('dob|d\\.o\\.b|date of birth|birth ?date|born on|janm tithi', '\\d{1,4}[/.-]\\d{1,2}[/.-]\\d{1,4}|\\d{1,2}\\s+[A-Za-z]{3,9}\\s+\\d{4}', true), group: 1 },
  { kind: 'passport', category: 'pii', re: labelled('passport', '[A-Z][0-9]{7}|[A-Z]{1,2}[0-9]{6,8}|[0-9]{9}', true), group: 1 },
  { kind: 'drivers_licence', category: 'pii', re: labelled('driving licen[cs]e|driver\'?s? licen[cs]e|dl', '[A-Z]{2}[\\s-]?\\d{2}[\\s-]?\\d{4}[\\s-]?\\d{7}|[A-Z0-9-]{6,16}'), group: 1, check: hasDigit },
  { kind: 'national_id', category: 'pii', re: labelled('national id|nin|nric|citizen id|id card|cnic|emirates id|ssn|tax id|tin', '[A-Z0-9-]{6,20}'), group: 1, check: hasDigit },
  // PII, India
  { kind: 'aadhaar', category: 'pii', re: /(?<![\d-])[2-9]\d{3}[\s-]\d{4}[\s-]\d{4}(?![\d-])/g, check: verhoeff },
  { kind: 'aadhaar', category: 'pii', re: labelled('aadhaa?r|aadhar|uid|uidai', '[2-9]\\d{11}', true), group: 1, check: verhoeff },
  { kind: 'aadhaar_vid', category: 'pii', re: labelled('vid|virtual id', '\\d{4}[\\s-]?\\d{4}[\\s-]?\\d{4}[\\s-]?\\d{4}'), group: 1 },
  { kind: 'pan', category: 'pii', re: /\b[A-Z]{3}[PCHABGJLFT][A-Z]\d{4}[A-Z]\b/g },
  { kind: 'voter_id', category: 'pii', re: labelled('voter id|voter|epic', '[A-Z]{3}\\d{7}', true), group: 1 },
  { kind: 'ration_card', category: 'pii', re: labelled('ration card', '[A-Z0-9]{8,15}'), group: 1, check: hasDigit },
  { kind: 'vehicle_registration', category: 'pii', re: labelled('vehicle|registration|rc|gaadi', '[A-Z]{2}[\\s-]?\\d{1,2}[\\s-]?[A-Z]{1,3}[\\s-]?\\d{4}'), group: 1 },
  // PII, US, UK and Canada
  { kind: 'us_ssn', category: 'pii', re: /(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/g, check: ssnOk },
  { kind: 'uk_nino', category: 'pii', re: /\b(?!BG|GB|NK|KN|TN|NT|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/g },
  { kind: 'canada_sin', category: 'pii', re: labelled('sin|social insurance', '\\d{3}[\\s-]?\\d{3}[\\s-]?\\d{3}'), group: 1, check: luhn },
  // PFI
  { kind: 'card_number', category: 'pfi', re: /(?<![\d-])(?:\d[ -]?){12,18}\d(?![\d-])/g, check: cardOk },
  { kind: 'card_cvv', category: 'pfi', re: labelled('cvv2?|cvc2?|security code', '\\d{3,4}', true), group: 1 },
  { kind: 'card_expiry', category: 'pfi', re: labelled('expiry|exp|valid thru|expires', '(?:0[1-9]|1[0-2])\\s?/\\s?(?:\\d{2}|\\d{4})', true), group: 1 },
  { kind: 'iban', category: 'pfi', re: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g, check: ibanOk },
  { kind: 'swift_bic', category: 'pfi', re: labelled('swift|bic', '[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?'), group: 1 },
  { kind: 'bank_account', category: 'pfi', re: labelled('account|a/c|acct|acc|khata', '\\d{9,18}'), group: 1 },
  { kind: 'ifsc', category: 'pfi', re: /\b[A-Z]{4}0[A-Z0-9]{6}\b/g, check: hasDigit },
  { kind: 'us_routing_number', category: 'pfi', re: labelled('routing|aba|rtn', '\\d{9}'), group: 1, check: abaOk },
  { kind: 'upi_id', category: 'pfi', re: /(?<![\w.-])[A-Za-z0-9._-]{2,}@(?:ok(?:axis|sbi|hdfcbank|icici)|ybl|ibl|axl|paytm|upi|apl|yapl|ptyes|ptaxis|pthdfc|ptsbi|axisbank|hdfcbank|icici|sbi|kotak|barodampay|aubank|idfcbank|indus|freecharge|jupiteraxis|fam|slice|naviaxis|waaxis|wahdfcbank|wasbi|waicici)(?![\w-]|\.\w)/gi },
  { kind: 'gstin', category: 'pfi', re: /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g },
  { kind: 'tan', category: 'pfi', re: labelled('tan', '[A-Z]{4}\\d{5}[A-Z]'), group: 1 },
  { kind: 'demat_account', category: 'pfi', re: labelled('demat|dp id|bo id|client id', 'IN\\d{14}|\\d{16}'), group: 1 },
  { kind: 'crypto_wallet', category: 'pfi', re: /\b(?:0x[a-fA-F0-9]{40}|bc1[a-z0-9]{25,59})\b/g },
  { kind: 'crypto_wallet', category: 'pfi', re: labelled('wallet|btc|bitcoin|trx|tron|address', '[13][a-km-zA-HJ-NP-Z1-9]{25,34}|T[A-Za-z1-9]{33}'), group: 1 },
  { kind: 'seed_phrase', category: 'pfi', re: labelled('seed phrase|mnemonic|recovery phrase|secret phrase', '(?:[a-z]+\\s+){11,23}[a-z]+'), group: 1 },
  // PHI
  { kind: 'abha_number', category: 'phi', re: /(?<![\d-])\d{2}-\d{4}-\d{4}-\d{4}(?![\d-])/g },
  { kind: 'abha_address', category: 'phi', re: /(?<![\w.])[A-Za-z0-9._]{4,}@(?:abdm|sbx)(?![\w-]|\.\w)/g },
  { kind: 'medical_record_number', category: 'phi', re: labelled('mrn|medical record|uhid|patient id|patient|ipd|opd|hospital id|hospital registration', '[A-Z0-9/-]{4,20}'), group: 1, check: hasDigit },
  { kind: 'health_insurance_id', category: 'phi', re: labelled('policy|member id|insurance id|insurance|health card|tpa id|claim', '[A-Z0-9/-]{6,24}'), group: 1, check: hasDigit },
  { kind: 'nhs_number', category: 'phi', re: labelled('nhs', '\\d{3}[\\s-]?\\d{3}[\\s-]?\\d{4}', true), group: 1, check: nhsOk },
  { kind: 'us_medicare_mbi', category: 'phi', re: /\b[1-9][AC-HJKMNP-RT-Y][AC-HJKMNP-RT-Y0-9]\d-?[AC-HJKMNP-RT-Y][AC-HJKMNP-RT-Y0-9]\d-?[AC-HJKMNP-RT-Y]{2}\d{2}\b/g },
  { kind: 'us_npi', category: 'phi', re: labelled('npi', '\\d{10}'), group: 1, check: (v) => luhn(`80840${digits(v)}`) },
  { kind: 'us_dea_number', category: 'phi', re: labelled('dea', '[A-Z]{2}\\d{7}'), group: 1 },
  { kind: 'icd10_code', category: 'phi', re: labelled('icd-?10|diagnosis|dx', '[A-TV-Z]\\d{2}(?:\\.\\d{1,4})?', true), group: 1 },
]

/**
 * `pasted` turns on the rules for what a person types or pastes (prompts and attached text): random-looking
 * tokens with no label, and credential blocks. Tool output, mostly code, does not get them.
 */
export type DetectOptions = { categories?: Partial<Record<Category, boolean>>; custom?: readonly CustomPattern[]; pasted?: boolean }

/** The person's own patterns, as stored in settings; a pattern that does not compile is left out. */
export function compileCustom(patterns: readonly CustomPattern[]): Rule[] {
  const rules: Rule[] = []
  for (const p of patterns.slice(0, 50)) {
    try {
      const re = new RegExp(p.pattern, 'g')
      if (re.test('')) continue // a pattern that matches nothing would replace every gap
      rules.push({ kind: kindName(p.name || 'custom'), category: 'secret', re, group: /\((?!\?)/.test(p.pattern) ? 1 : 0 })
    } catch {
      // not a valid pattern
    }
  }
  return rules
}

export function kindName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'secret'
}

/** Every credential and personal, financial or health value found in `text`. */

// ---------- pasted text: tokens with no label, credential blocks ----------

const TOKEN_CHARS = /^[A-Za-z0-9!#$%^&*+=?~_-]+$/
const TOKEN_SYMBOL = /[!#$%^&*+=?~]/

function entropy(v: string): number {
  const counts = new Map<string, number>()
  for (const c of v) counts.set(c, (counts.get(c) ?? 0) + 1)
  let h = 0
  for (const n of counts.values()) h -= (n / v.length) * Math.log2(n / v.length)
  return h
}

/** Reads as words joined in code style (`getUser2Name`, `ParseConfig`), not as random characters. */
function wordLike(v: string): boolean {
  const parts = v.split(/(?=[A-Z][a-z])|(?<=[a-z])(?=[A-Z])|(?<=\d)(?=\D)|(?<=\D)(?=\d)/).filter((x) => /[A-Za-z]/.test(x))
  return parts.length > 0 && parts.every((x) => x.length >= 3 && /[aeiouy]/i.test(x) && (x.match(/[aeiouy]/gi)?.length ?? 0) / x.length >= 0.2)
}

/**
 * A password or key written with no label: 10 to 128 characters that mix lower case, upper case and digits
 * (or letters, digits and a symbol), spread out, and not shaped like an id, a hash or a name in code.
 */
export function looksRandom(word: string): boolean {
  if (word.length < 10 || word.length > 128 || !TOKEN_CHARS.test(word)) return false
  if (/^(?:toolu|srvtoolu|msg|req|evt|run|sess)_/i.test(word)) return false
  // A dashed or underscored token: judge its longest piece (`index-BJ1N2O1V` is a file hash, not a key).
  const core = word.split(/[-_]/).sort((a, b) => b.length - a.length)[0] ?? ''
  if (core.length < 10) return false
  if (/^[0-9a-f]+$/i.test(core) || /^\d+$/.test(core)) return false
  const lower = /[a-z]/.test(core), upper = /[A-Z]/.test(core), digit = /\d/.test(core)
  const mixed = (lower && upper && digit) || ((lower || upper) && digit && TOKEN_SYMBOL.test(core))
  if (!mixed || wordLike(core)) return false
  return entropy(core) >= 3
}

function pastedTokens(text: string, add: (v: string, kind: string) => void): void {
  for (const raw of text.split(/\s+/)) {
    const word = raw.replace(/^["'`([{<]+/, '').replace(/["'`)\]}>.,;:!?]+$/, '')
    if (!hasPlaceholder(word) && looksRandom(word)) add(word, 'token')
  }
}

const USER_LABEL = 'user(?:\\s?name)?|login(?:\\s?id)?|user\\s?id|uname|account|e-?mail(?:\\s?id)?'
const HOST_LABEL = '(?:smtp\\s?|server\\s?|db\\s?|database\\s?|mail\\s?)?(?:host(?:\\s?name)?|server(?:\\s?ip)?|ip(?:\\s?address)?|port|url|endpoint|smtp)'
const PASS_LABEL = 'pass(?:word|wd|code|phrase)?|pwd|pin|secret|api\\s?key|key|token|otp'
const labelLine = (words: string) => new RegExp(`^\\s*(?:[-*•]\\s*)?(?:${words})\\s*(?:[-:=\\u2013\\u2014]+|\\s(?=\\S))\\s*(.*?)\\s*$|^\\s*(?:[-*•]\\s*)?(?:${words})\\s*[-:=\\u2013\\u2014]*\\s*$`, 'i')
const USER_LINE = labelLine(USER_LABEL)
const HOST_LINE = labelLine(HOST_LABEL)
const PASS_LINE = labelLine(PASS_LABEL)

/**
 * A credential block: a user line near a password or server line ("Username - x / Password - y / Server IP …").
 * Its user name and password are hidden whatever they look like; a label alone on its line takes the next line.
 */
function credentialBlocks(text: string, add: (v: string, kind: string) => void): void {
  const lines = text.split(/\r?\n/)
  const at = (i: number) => lines[i] ?? ''
  const nextValue = (i: number) => {
    for (let j = i + 1; j < Math.min(lines.length, i + 3); j++) if (at(j).trim()) return at(j).trim()
    return ''
  }
  const take = (i: number, re: RegExp, kind: string) => {
    const m = re.exec(at(i))
    if (!m) return
    const v = (m[1] ?? '').replace(/^["'`]|["'`]$/g, '') || nextValue(i)
    if (v && !/\s/.test(v) && v.length <= 256) add(v, kind)
  }
  for (let i = 0; i < lines.length; i++) {
    if (!USER_LINE.test(at(i)) && !PASS_LINE.test(at(i))) continue
    let user = false, pass = false, host = false
    for (let j = Math.max(0, i - 6); j < Math.min(lines.length, i + 7); j++) {
      user ||= USER_LINE.test(at(j))
      pass ||= PASS_LINE.test(at(j))
      host ||= HOST_LINE.test(at(j))
    }
    if (!(user && (pass || host)) && !(pass && host)) continue
    if (USER_LINE.test(at(i))) take(i, USER_LINE, 'username')
    else take(i, PASS_LINE, 'password')
  }
}

export function detect(text: string, opts: DetectOptions = {}): Find[] {
  const on = (c: Category) => opts.categories?.[c] !== false
  const out: Find[] = []
  const add = (value: string | undefined, kind: string, category: Category) => {
    const v = value?.trim()
    if (v && v.length >= 3 && on(category) && !hasPlaceholder(v) && !NOT_A_VALUE.test(v)) out.push({ value: v, kind: kindName(kind), category })
  }
  const run = (r: Rule) => {
    r.re.lastIndex = 0
    for (const m of text.matchAll(r.re)) {
      const v = m[r.group ?? 0] ?? m[0]
      if (v !== undefined && (!r.check || r.check(v))) add(v, r.kind, r.category)
    }
  }

  if (on('secret')) {
    // NAME=value (.env, shell, ini) and name: value (YAML) lines.
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+|set\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*([=:])\s*(.+)$/.exec(line)
      if (!m) continue
      const [, name = '', sep, raw = ''] = m
      if (!SECRET_NAME.test(name) || NOT_SECRET_NAMES.has(name)) continue
      // Code (`password = getPassword()`, `token: string,`) is not data: lower-case names count only with a quoted value.
      if (!isEnvName(name) && (CODE_LIKE.test(raw) || /,\s*$/.test(raw)) && !isQuoted(raw)) continue
      if (sep === '=' && !isEnvName(name) && !isQuoted(raw)) continue
      const v = unquote(raw.replace(/,\s*$/, ''))
      if (v && !CODE_LIKE.test(v) && v.toLowerCase() !== name.toLowerCase()) add(v, name, 'secret')
    }
    // NAME=value inside a line ("run with API_TOKEN=abc ./start"): upper-case names only.
    for (const m of text.matchAll(/(?<![\w$.])([A-Z][A-Z0-9_]*)=(["']?)([^\s"']{3,})\2/g)) {
      if (SECRET_NAME.test(m[1]!) && !NOT_SECRET_NAMES.has(m[1]!) && !CODE_LIKE.test(m[3]!)) add(m[3], m[1]!, 'secret')
    }
    // "name": "value" pairs in JSON and object literals, after `{`, `,` or a line start (not `a ? 'x' : 'y'`).
    for (const m of text.matchAll(/(?:^|[{,(]|\n)\s*["']?([A-Za-z_][A-Za-z0-9_.-]*)["']?\s*:\s*(["'])([^"'\n]{3,})\2/gm)) {
      // `{ secret: 'secret' }` names a kind, it holds no value.
      if (SECRET_NAME.test(m[1]!) && !NOT_SECRET_NAMES.has(m[1]!) && m[3]!.toLowerCase() !== m[1]!.toLowerCase()) add(m[3], m[1]!, 'secret')
    }
    for (const r of SECRET_SHAPES) run(r)
    for (const r of compileCustom(opts.custom ?? [])) run(r)
    if (opts.pasted) {
      credentialBlocks(text, (v, kind) => add(v, kind, 'secret'))
      pastedTokens(text, (v, kind) => add(v, kind, 'secret'))
    }
  }
  for (const r of DATA_RULES) if (on(r.category)) run(r)
  const seen = new Set<string>()
  return out.filter((f) => (seen.has(f.value) ? false : (seen.add(f.value), true)))
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function b64(v: string): string {
  try {
    let bin = ''
    for (const byte of new TextEncoder().encode(v)) bin += String.fromCharCode(byte)
    return btoa(bin)
  } catch {
    return ''
  }
}

/** Shortest value replaced wherever it appears; shorter ones only where detection finds them again. */
const MIN_KNOWN_LENGTH = 6

export type Entry = { value: string; kind: string; category: Category; ref: string }

/**
 * The values hidden in this session, each with its reference: the service's number (`7`) when it stored the
 * value, else a session-only one (`s1`). Kept in the plugin's memory only, never in `$.state`.
 */
export class ShieldTable {
  private entries: Entry[] = []
  private local = 0
  private compiled: RegExp | null = null

  get size(): number { return this.entries.length }
  has(value: string): boolean { return this.entries.some((e) => e.value === value) }
  /** Whether `kind#ref` is the placeholder of a value in this table. */
  knows(kind: string, ref: string): boolean { return this.entries.some((e) => e.kind === kind && e.ref === ref) }
  list(): readonly Entry[] { return this.entries }

  add(f: Find, ref?: string): Entry {
    const known = this.entries.find((e) => e.value === f.value)
    if (known) {
      if (ref && known.ref.startsWith('s')) known.ref = ref
      return known
    }
    const e: Entry = { ...f, ref: ref ?? `s${++this.local}` }
    this.entries.push(e)
    this.compiled = null
    return e
  }

  /**
   * Takes the values the service stores for this project, so a value hidden once stays hidden in every later
   * session. Values the service forgot are dropped; session-only ones (`s1`) stay.
   */
  sync(stored: ReadonlyArray<{ n: number; kind: string; category: Category; value: string }>): number {
    const keep = new Set(stored.map((v) => v.value))
    const before = this.entries.length
    this.entries = this.entries.filter((e) => e.ref.startsWith('s') || keep.has(e.value))
    let added = 0
    for (const v of stored) {
      if (!this.has(v.value)) added++
      this.add({ value: v.value, kind: v.kind, category: v.category }, String(v.n))
    }
    if (added || this.entries.length !== before) this.compiled = null
    return added
  }

  /** Replaces each known value (longest first), also URL-encoded or base64, where it is not part of a longer word. */
  mask(text: string): string {
    if (this.entries.length === 0) return text
    if (!this.compiled) {
      const forms: Array<[string, Entry]> = []
      for (const e of this.entries) {
        if (e.value.length < MIN_KNOWN_LENGTH) continue
        for (const f of new Set([e.value, encodeURIComponent(e.value), b64(e.value)])) if (f.length >= MIN_KNOWN_LENGTH) forms.push([f, e])
      }
      forms.sort((a, b) => b[0].length - a[0].length)
      this.forms = forms
      this.compiled = forms.length ? new RegExp(`(?<![A-Za-z0-9])(?:${forms.map(([f]) => escapeRe(f)).join('|')})(?![A-Za-z0-9])`, 'g') : /(?!)/g
    }
    return text.replace(this.compiled, (m) => {
      const e = this.forms.find(([f]) => f === m)?.[1]
      return e ? placeholder(e.kind, e.ref) : m
    })
  }
  private forms: Array<[string, Entry]> = []
}

/** Masks `text`: values found now and values hidden earlier. Returns the text and what was newly found. */
export function shieldText(table: ShieldTable, text: string, opts: DetectOptions): { text: string; found: Find[] } {
  const found = detect(text, opts).filter((f) => !table.has(f.value))
  const seen = new Set<string>()
  const fresh = found.filter((f) => (seen.has(f.value) ? false : (seen.add(f.value), true)))
  for (const f of fresh) table.add(f)
  let out = table.mask(text)
  // Short values (under the length the table replaces everywhere) are replaced where they were found.
  for (const f of detect(out, opts)) {
    const e = table.list().find((x) => x.value === f.value)
    if (e) out = out.split(f.value).join(placeholder(e.kind, e.ref))
  }
  return { text: out, found: fresh }
}

/** Counts by category, e.g. "3 secret, 1 personal". */
export function describeCounts(c: Partial<Record<Category, number>>): string {
  const names: Record<Category, string> = { secret: 'secret', pii: 'personal', pfi: 'financial', phi: 'health' }
  return CATEGORIES.filter((k) => (c[k] ?? 0) > 0).map((k) => `${c[k]} ${names[k]}`).join(', ')
}

export function countByCategory(finds: readonly Find[]): Partial<Record<Category, number>> {
  const c: Partial<Record<Category, number>> = {}
  for (const f of finds) c[f.category] = (c[f.category] ?? 0) + 1
  return c
}

/** Masks every string inside a tool result, keeping its shape. */
export function shieldDeep(table: ShieldTable, x: unknown, opts: DetectOptions, found: Find[], key = ''): [unknown, boolean] {
  if (typeof x === 'string') {
    if (key === 'base64' || x.length > MAX_SCAN_CHARS) return [x, false]
    const r = shieldText(table, x, opts)
    found.push(...r.found)
    return [r.text, r.text !== x]
  }
  if (Array.isArray(x)) {
    let changed = false
    const a = x.map((v) => {
      const [m, c] = shieldDeep(table, v, opts, found, key)
      changed ||= c
      return m
    })
    return [a, changed]
  }
  if (x && typeof x === 'object') {
    let changed = false
    const o: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(x)) {
      const [m, c] = shieldDeep(table, v, opts, found, k)
      changed ||= c
      o[k] = m
    }
    return [o, changed]
  }
  return [x, false]
}

/** Tools whose input writes text somewhere: a placeholder there would replace the real value. */
const WRITING_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash'])

/**
 * Why a tool call that carries a placeholder is refused, or null. The call is refused, never rewritten:
 * auto mode does not run a call a hook changed.
 */
/**
 * `known` says whether a placeholder stands for a value this session hid. Given, only those are refused: a
 * placeholder written as an example (a test, a doc) is plain text.
 */
export function placeholderGuard(tool: string, input: unknown, known?: (kind: string, ref: string) => boolean): string | null {
  if (!WRITING_TOOLS.has(tool)) return null
  const text = JSON.stringify(input ?? null)
  const m = [...text.matchAll(/⟦secret:([a-z0-9_]{1,40})#(s?\d{1,6})⟧/g)].find((x) => !known || known(x[1]!, x[2]!))
  if (!m) return null
  const ref = `${m[1]}#${m[2]}`
  if (tool === 'Bash') {
    return m[2]!.startsWith('s')
      ? `TokenMind Shield: ${ref} is hidden for this session only, so no command can use it. Ask the person to attach this folder to TokenMind, or to run the command themselves.`
      : `TokenMind Shield: this command holds the placeholder for ${ref}, which would run as the literal text. Read the value when the command runs instead: $(tokenmind secret get ${ref}). The value never appears in the command.`
  }
  return `TokenMind Shield: this ${tool} holds the placeholder for ${ref}. Writing it would replace the real value with the placeholder. Leave the lines that hold hidden values as they are, edit around them, or ask the person to change them.`
}

export function shieldSettings(s: Partial<ShieldSettings> | undefined): ShieldSettings {
  return {
    enabled: s?.enabled ?? DEFAULT_SHIELD.enabled,
    categories: { ...DEFAULT_SHIELD.categories, ...(s?.categories ?? {}) },
    onError: s?.onError ?? DEFAULT_SHIELD.onError,
    pastedRules: s?.pastedRules ?? DEFAULT_SHIELD.pastedRules,
    customPatterns: s?.customPatterns ?? [],
  }
}

/** New values in `text` that the table has not hidden yet, one per value. */
export function newFinds(table: ShieldTable, text: string, opts: DetectOptions): Find[] {
  const seen = new Set<string>()
  return detect(text, opts).filter((f) => !table.has(f.value) && (seen.has(f.value) ? false : (seen.add(f.value), true)))
}

/** Strings of a tool result to scan; base64 payloads (images, files) are left alone. */
export function resultStrings(x: unknown, out: string[] = [], key = ''): string[] {
  if (typeof x === 'string') {
    if (key !== 'base64' && x.length <= MAX_SCAN_CHARS) out.push(x)
  } else if (Array.isArray(x)) for (const v of x) resultStrings(v, out, key)
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) resultStrings(v, out, k)
  return out
}

/** Longer texts pass unscanned (4 MiB, what one file read may answer). */
export const MAX_SCAN_CHARS = 4 * 1024 * 1024

export type HiddenCounts = Record<Category, number>
export const NO_HIDDEN: HiddenCounts = { secret: 0, pii: 0, pfi: 0, phi: 0 }

export function addCounts(c: HiddenCounts, finds: readonly Find[]): HiddenCounts {
  const next = { ...c }
  for (const f of finds) next[f.category] += 1
  return next
}

/** The panel's Secret Shield row. */
export function shieldRow(s: ShieldSettings, hidden: HiddenCounts): string {
  if (!s.enabled) return 'off'
  const on = CATEGORIES.filter((c) => s.categories[c]).length
  const what = describeCounts(hidden)
  return `on${on < CATEGORIES.length ? ` (${on} of ${CATEGORIES.length} kinds)` : ''} · ${what ? `hid ${what} this session` : 'nothing hidden yet'}`
}

/** The result with each string found in `swap` replaced, keeping its shape. */
export function replaceStrings(x: unknown, swap: ReadonlyMap<string, string>): unknown {
  if (typeof x === 'string') return swap.get(x) ?? x
  if (Array.isArray(x)) return x.map((v) => replaceStrings(v, swap))
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, replaceStrings(v, swap)]))
  return x
}
