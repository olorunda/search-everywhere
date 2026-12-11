// Plain-node tests for the matcher (no editor needed): `npm test`.
import * as assert from 'assert';
import { normalizePattern, parseLineSuffix, parseQualified, score, scoreFile } from '../fuzzy';

function rank(query: string, targets: string[]): string[] {
  const p = normalizePattern(query);
  return targets
    .map((t) => ({ t, s: score(p, t) }))
    .filter((x) => x.s !== undefined)
    .sort((a, b) => b.s! - a.s!)
    .map((x) => x.t);
}

// CamelHumps
assert.ok(score('fas', 'FacilityAuthorizeService') !== undefined);
assert.deepStrictEqual(rank('FAS', ['FileArchiveSomething', 'FacilityAuthorizeService', 'fastcgi']).slice(0, 2).sort(), [
  'FacilityAuthorizeService',
  'FileArchiveSomething',
]);
assert.strictEqual(rank('FAS', ['fastcgi', 'FacilityAuthorizeService'])[0], 'FacilityAuthorizeService');

// Wildcards via spaces
assert.ok(score(normalizePattern('fac serv'), 'FacilityAuthorizeService') !== undefined);

// Exact and prefix beat longer names
assert.strictEqual(rank('admin', ['AdminController.php', 'Admin', 'BadminTon'])[0], 'Admin');
assert.strictEqual(rank('Admin.php', ['AdminController.php', 'Admin.php'])[0], 'Admin.php');

// Non-matches
assert.strictEqual(score('xyz', 'Admin.php'), undefined);

// Path queries
const p = normalizePattern('traits/admin');
assert.ok(scoreFile(p, 'traits/admin', 'Admin.php', 'app/Repository/Traits/Admin.php') !== undefined);
assert.strictEqual(scoreFile(p, 'traits/admin', 'Admin.php', 'app/Http/Admin.php'), undefined);

// Basename matches outrank directory-only matches
const q = normalizePattern('geo');
assert.ok(scoreFile(q, 'geo', 'GeoCode.php', 'app/Console/GeoCode.php')! > scoreFile(q, 'geo', 'Kernel.php', 'app/geo/Kernel.php')!);

// :line:col suffix
assert.deepStrictEqual(parseLineSuffix('Admin.php:42'), { query: 'Admin.php', line: 42, column: undefined });
assert.deepStrictEqual(parseLineSuffix('Admin.php:42:7'), { query: 'Admin.php', line: 42, column: 7 });
assert.deepStrictEqual(parseLineSuffix('Admin.php'), { query: 'Admin.php' });

// Qualified symbol queries
assert.deepStrictEqual(parseQualified('Admin::allowed', false), { container: 'Admin', member: 'allowed' });
assert.deepStrictEqual(parseQualified('Admin->allowed', false), { container: 'Admin', member: 'allowed' });
assert.deepStrictEqual(parseQualified('User.getReal', false), { container: 'User', member: 'getReal' });
assert.deepStrictEqual(parseQualified('App\\Admin::check', false), { container: 'App\\Admin', member: 'check' });
assert.deepStrictEqual(parseQualified('Services\\Facility', true), { container: 'Services', member: 'Facility' });
assert.deepStrictEqual(parseQualified('$partner', false), { member: 'partner' });
assert.deepStrictEqual(parseQualified('Admin::', false), { member: 'Admin' });

// Speed: 100k file names in well under a frame budget per keystroke.
const names = Array.from({ length: 100_000 }, (_, i) => `SomeLongishServiceName${i}Controller.php`);
const t0 = Date.now();
let hits = 0;
for (const n of names) if (score('slsc', n) !== undefined) hits++;
const ms = Date.now() - t0;
assert.strictEqual(hits, names.length);
console.log(`all fuzzy tests passed (100k scored in ${ms}ms)`);
