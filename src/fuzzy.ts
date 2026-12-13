/**
 * PhpStorm-style fuzzy matcher.
 *
 * - Case-insensitive subsequence matching ("upc" -> UserProfileController)
 * - CamelHump / word-start bonuses ("UPC", "userProf", "user_prof")
 * - Spaces and `*` in the pattern are wildcards ("user prof")
 * - Consecutive runs score higher than scattered characters
 *
 * Scoring is a port of the fzy algorithm (O(n*m) DP), which is fast enough to
 * rank ~100k file names per keystroke after a cheap subsequence pre-filter.
 */

const SCORE_MIN = -Infinity;
const SCORE_GAP_LEADING = -0.005;
const SCORE_GAP_TRAILING = -0.005;
const SCORE_GAP_INNER = -0.01;
const SCORE_MATCH_CONSECUTIVE = 1.0;
const SCORE_MATCH_SLASH = 0.9;
const SCORE_MATCH_WORD = 0.8;
const SCORE_MATCH_CAPITAL = 0.7;
const SCORE_MATCH_DOT = 0.6;

const MAX_TARGET = 512;

/**
 * Normalise a user query into the pattern the matcher uses. Case is kept:
 * matching is case-insensitive, but an uppercase letter the user typed is a
 * CamelHump anchor ("UPC" prefers UpdatePriceCache over upcoming).
 */
export function normalizePattern(query: string): string {
  return query.replace(/[\s*]+/g, '');
}

const HUMP_BONUS = 0.5;

function isUpper(c: string): boolean {
  return c !== c.toLowerCase() && c === c.toUpperCase();
}

function isLowerOrDigit(c: string): boolean {
  return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
}

function isLetterOrDigit(c: string): boolean {
  return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || (c > '\x7f' && c.toLowerCase() !== c.toUpperCase());
}

function charBonus(prev: string, cur: string): number {
  if (prev === '/' || prev === '\\') return SCORE_MATCH_SLASH;
  if (prev === '_' || prev === '-' || prev === ' ' || prev === ':' || prev === '$') return SCORE_MATCH_WORD;
  if (prev === '.') return SCORE_MATCH_DOT;
  if (isLowerOrDigit(prev) && isUpper(cur)) return SCORE_MATCH_CAPITAL;
  return 0;
}

/** Letters and digits only: what is left of a query once punctuation is ignored. */
export function stripPunctuation(pattern: string): string {
  return pattern.replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Cheap pre-filter: could `pattern` match `targetLower` at all? Punctuation in
 * the pattern is skipped because `score` may ignore it (see below), so this
 * never rejects something `score` would accept.
 */
export function hasMatch(pattern: string, targetLower: string): boolean {
  pattern = pattern.toLowerCase();
  let j = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (!isLetterOrDigit(c)) continue;
    j = targetLower.indexOf(c, j);
    if (j === -1) return false;
    j++;
  }
  return true;
}

/**
 * Score `target` against a normalised `pattern`. Returns `undefined` when it
 * does not match. Higher is better. Exact and prefix matches get a boost so
 * "Invoice" ranks Invoice.php above InvoiceController.php.
 *
 * Like PhpStorm, punctuation the user types is optional: `invoice_controller`,
 * `user-profile`, `checkPass()` and `$order` still match
 * InvoiceController, UserProfileController, checkPasswordStrength and
 * orderPayment, ranked slightly below names that contain the punctuation.
 */
export function score(original: string, target: string): number | undefined {
  const strict = scoreStrict(original, target);
  if (strict !== undefined) return strict;
  const loose = stripPunctuation(original);
  if (!loose || loose === original) return undefined;
  const s = scoreStrict(loose, target);
  return s === undefined ? undefined : s - 1;
}

function scoreStrict(original: string, target: string): number | undefined {
  const pattern = original.toLowerCase();
  const n = pattern.length;
  if (n === 0) return 0;
  if (target.length > MAX_TARGET) target = target.slice(target.length - MAX_TARGET);
  const m = target.length;
  if (n > m) return undefined;

  const lower = target.toLowerCase();
  let k = 0;
  for (let i = 0; i < n; i++) {
    k = lower.indexOf(pattern[i], k);
    if (k === -1) return undefined;
    k++;
  }

  let raw: number;
  if (n === m) {
    raw = 1000; // exact (case-insensitive) match
  } else {
    const bonus = new Float64Array(m);
    let prev = '/';
    for (let j = 0; j < m; j++) {
      bonus[j] = charBonus(prev, target[j]);
      prev = target[j];
    }

    let D = new Float64Array(m);
    let M = new Float64Array(m);
    let prevD = new Float64Array(m);
    let prevM = new Float64Array(m);

    for (let i = 0; i < n; i++) {
      let prevScore = SCORE_MIN;
      const gap = i === n - 1 ? SCORE_GAP_TRAILING : SCORE_GAP_INNER;
      const hump = isUpper(original[i]);
      for (let j = 0; j < m; j++) {
        if (pattern[i] === lower[j]) {
          let s = SCORE_MIN;
          if (i === 0) {
            s = j * SCORE_GAP_LEADING + bonus[j];
          } else if (j > 0) {
            s = Math.max(prevM[j - 1] + bonus[j], prevD[j - 1] + SCORE_MATCH_CONSECUTIVE);
          }
          if (hump) s += bonus[j] > 0 ? HUMP_BONUS : -HUMP_BONUS;
          D[j] = s;
          M[j] = prevScore = Math.max(s, prevScore + gap);
        } else {
          D[j] = SCORE_MIN;
          M[j] = prevScore = prevScore + gap;
        }
      }
      [prevD, D] = [D, prevD];
      [prevM, M] = [M, prevM];
    }
    raw = prevM[m - 1];
    if (raw === SCORE_MIN) return undefined;
  }

  // Prefix boost, unless the user's capitals say they meant CamelHumps.
  if (lower.startsWith(pattern) && (original === pattern || target.startsWith(original))) raw += 2;
  return raw;
}

/** Split a query like `Invoice.php:42:7` into the pattern and an optional position. */
export function parseLineSuffix(query: string): { query: string; line?: number; column?: number } {
  const m = /^(.*?)(?::(\d+))(?::(\d+))?\s*$/.exec(query);
  if (!m || !m[1]) return { query };
  return {
    query: m[1],
    line: Math.max(1, parseInt(m[2], 10)),
    column: m[3] ? Math.max(1, parseInt(m[3], 10)) : undefined,
  };
}

/**
 * Score a file: the basename wins, falling back to the full relative path
 * (always used when the query contains a `/`, e.g. `models/invoice`).
 */
export function scoreFile(pattern: string, rawQuery: string, basename: string, relativePath: string): number | undefined {
  if (rawQuery.includes('/') || rawQuery.includes('\\')) {
    const s = score(pattern.replace(/\\/g, '/'), relativePath);
    return s === undefined ? undefined : s - 0.001 * relativePath.length;
  }
  const s = score(pattern, basename);
  if (s !== undefined) return s - 0.0005 * relativePath.length;
  const dir = score(pattern, relativePath);
  return dir === undefined ? undefined : dir - 5;
}

const SOURCE_EXTENSIONS = /^(php|phtml|js|jsx|ts|tsx|mjs|cjs|vue|svelte|go|py|dart|java|kt|kts|cs|rs|swift|rb|scala|groovy)$/i;
const SELF_REFERENCES = /^(this|self|static|parent|super|cls)$/i;

/**
 * Split `Container::member` style queries for class/symbol search.
 * Understands `Invoice::check`, `Invoice->check`, `$this->check`, `self::check`,
 * `User.find(`, `Invoice#check`, `App\Invoice::check` and `Invoice.php` (Classes).
 * Whitespace, `*` and noise like `( ) $ @ ;` are ignored.
 */
export function parseQualified(query: string, classes: boolean): { container?: string; member: string } {
  let q = query
    // Leading declaration keywords copied from code: `new Foo(`, `function bar`, `class Baz`.
    .replace(/^\s*(?:(?:new|function|fn|func|def|class|interface|trait|enum|struct|extends|implements|use|public|private|protected|static|abstract|final|async|export|default)\s+)+/i, '')
    .replace(/[\s*]+/g, '')
    .replace(/->|\?->/g, '::')
    .replace(/[()[\]{};,'"`@&!?=<>%$]+/g, '');

  if (classes) {
    // `Invoice::check` in the Classes tab means the class Invoice.
    q = q.split('::')[0];
    let parts = q.split(/[\\.]/).filter(Boolean);
    // `Invoice.php` means the class in Invoice.php.
    if (parts.length > 1 && SOURCE_EXTENSIONS.test(parts[parts.length - 1])) parts = parts.slice(0, -1);
    if (parts.length === 0) return { member: '' };
    const member = parts[parts.length - 1];
    const container = parts.length > 1 ? parts[parts.length - 2] : undefined;
    return container ? { container, member } : { member };
  }

  const m = /^(.*)(?:::|#|\.|\\)([^.:#\\]*)$/.exec(q);
  if (m && m[2]) {
    const container = m[1].split(/::|#|\.|\\/).filter(Boolean).pop();
    if (!container || SELF_REFERENCES.test(container)) return { member: m[2] };
    return { container, member: m[2] };
  }
  return { member: q.replace(/[:.#\\]+/g, '') };
}
