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
assert.deepStrictEqual(parseQualified('App\\Admin::check', false), { container: 'Admin', member: 'check' });
assert.deepStrictEqual(parseQualified('Services\\Facility', true), { container: 'Services', member: 'Facility' });
assert.deepStrictEqual(parseQualified('$partner', false), { member: 'partner' });
assert.deepStrictEqual(parseQualified('Admin::', false), { member: 'Admin' });

// Special characters (regression: these used to return nothing)
const matches = (q: string, target: string) => score(normalizePattern(q), target) !== undefined;
assert.ok(matches('admin_controller', 'AdminController.php'));
assert.ok(matches('facility-authorize', 'FacilityAuthorizeService'));
assert.ok(matches('check_lily', 'checkLilypondAuthChecks'));
assert.ok(matches('checkLily()', 'checkLilypondAuthChecks'));
assert.ok(matches('$partnerPayment', 'partnerPaymentService'));
assert.ok(matches('@Admin', 'Admin'));
assert.ok(matches('user_id', 'user_id'));
assert.ok(!matches('admin_xyz', 'AdminController.php'));
// Names that really contain the punctuation still rank first.
assert.ok(score('user_id', 'user_id')! > score('user_id', 'userId')!);
assert.ok(score('_token', '_token')! > score('_token', 'tokenizer')!);
assert.deepStrictEqual(parseQualified('checkLily()', false), { member: 'checkLily' });
assert.deepStrictEqual(parseQualified('$this->check', false), { member: 'check' });
assert.deepStrictEqual(parseQualified('self::check', false), { member: 'check' });
assert.deepStrictEqual(parseQualified('static::create(', false), { member: 'create' });
assert.deepStrictEqual(parseQualified('$user?->profile', false), { container: 'user', member: 'profile' });
assert.deepStrictEqual(parseQualified('User::find(', false), { container: 'User', member: 'find' });
assert.deepStrictEqual(parseQualified('Admin.php', true), { member: 'Admin' });
assert.deepStrictEqual(parseQualified('Admin::check', true), { member: 'Admin' });
assert.deepStrictEqual(parseQualified('new FacilityAuthorizeService(', true), { member: 'FacilityAuthorizeService' });
assert.deepStrictEqual(parseQualified('@Admin', true), { member: 'Admin' });
assert.deepStrictEqual(parseQualified('function checkLily', false), { member: 'checkLily' });
assert.deepStrictEqual(parseQualified('public static function checkLily(', false), { member: 'checkLily' });
assert.deepStrictEqual(parseQualified('class Admin {', true), { member: 'Admin' });

// Speed: 100k file names in well under a frame budget per keystroke.
const names = Array.from({ length: 100_000 }, (_, i) => `SomeLongishServiceName${i}Controller.php`);
const t0 = Date.now();
let hits = 0;
for (const n of names) if (score('slsc', n) !== undefined) hits++;
const ms = Date.now() - t0;
assert.strictEqual(hits, names.length);
console.log(`all fuzzy tests passed (100k scored in ${ms}ms)`);
