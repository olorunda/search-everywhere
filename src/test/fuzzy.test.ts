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
assert.ok(score('upc', 'UserProfileController') !== undefined);
assert.deepStrictEqual(rank('UPC', ['UpdatePriceCache', 'UserProfileController', 'upcoming']).slice(0, 2).sort(), [
  'UpdatePriceCache',
  'UserProfileController',
]);
assert.strictEqual(rank('UPC', ['upcoming', 'UserProfileController'])[0], 'UserProfileController');

// Wildcards via spaces
assert.ok(score(normalizePattern('user prof'), 'UserProfileController') !== undefined);

// Exact and prefix beat longer names
assert.strictEqual(rank('invoice', ['InvoiceController.php', 'Invoice', 'Reinvoice'])[0], 'Invoice');
assert.strictEqual(rank('Invoice.php', ['InvoiceController.php', 'Invoice.php'])[0], 'Invoice.php');

// Non-matches
assert.strictEqual(score('xyz', 'Invoice.php'), undefined);

// Path queries
const p = normalizePattern('models/invoice');
assert.ok(scoreFile(p, 'models/invoice', 'Invoice.php', 'app/Models/Invoice.php') !== undefined);
assert.strictEqual(scoreFile(p, 'models/invoice', 'Invoice.php', 'app/Http/Invoice.php'), undefined);

// Basename matches outrank directory-only matches
const q = normalizePattern('geo');
assert.ok(scoreFile(q, 'geo', 'GeoCode.php', 'app/Console/GeoCode.php')! > scoreFile(q, 'geo', 'Kernel.php', 'app/geo/Kernel.php')!);

// :line:col suffix
assert.deepStrictEqual(parseLineSuffix('Invoice.php:42'), { query: 'Invoice.php', line: 42, column: undefined });
assert.deepStrictEqual(parseLineSuffix('Invoice.php:42:7'), { query: 'Invoice.php', line: 42, column: 7 });
assert.deepStrictEqual(parseLineSuffix('Invoice.php'), { query: 'Invoice.php' });

// Qualified symbol queries
assert.deepStrictEqual(parseQualified('Invoice::paid', false), { container: 'Invoice', member: 'paid' });
assert.deepStrictEqual(parseQualified('Invoice->paid', false), { container: 'Invoice', member: 'paid' });
assert.deepStrictEqual(parseQualified('User.getName', false), { container: 'User', member: 'getName' });
assert.deepStrictEqual(parseQualified('App\\Invoice::check', false), { container: 'Invoice', member: 'check' });
assert.deepStrictEqual(parseQualified('Services\\Billing', true), { container: 'Services', member: 'Billing' });
assert.deepStrictEqual(parseQualified('$order', false), { member: 'order' });
assert.deepStrictEqual(parseQualified('Invoice::', false), { member: 'Invoice' });

// Special characters (regression: these used to return nothing)
const matches = (q: string, target: string) => score(normalizePattern(q), target) !== undefined;
assert.ok(matches('invoice_controller', 'InvoiceController.php'));
assert.ok(matches('user-profile', 'UserProfileController'));
assert.ok(matches('check_pass', 'checkPasswordStrength'));
assert.ok(matches('checkPass()', 'checkPasswordStrength'));
assert.ok(matches('$orderPayment', 'orderPaymentService'));
assert.ok(matches('@Invoice', 'Invoice'));
assert.ok(matches('user_id', 'user_id'));
assert.ok(!matches('invoice_xyz', 'InvoiceController.php'));
// Names that really contain the punctuation still rank first.
assert.ok(score('user_id', 'user_id')! > score('user_id', 'userId')!);
assert.ok(score('_token', '_token')! > score('_token', 'tokenizer')!);
assert.deepStrictEqual(parseQualified('checkPass()', false), { member: 'checkPass' });
assert.deepStrictEqual(parseQualified('$this->check', false), { member: 'check' });
assert.deepStrictEqual(parseQualified('self::check', false), { member: 'check' });
assert.deepStrictEqual(parseQualified('static::create(', false), { member: 'create' });
assert.deepStrictEqual(parseQualified('$user?->profile', false), { container: 'user', member: 'profile' });
assert.deepStrictEqual(parseQualified('User::find(', false), { container: 'User', member: 'find' });
assert.deepStrictEqual(parseQualified('Invoice.php', true), { member: 'Invoice' });
assert.deepStrictEqual(parseQualified('Invoice::check', true), { member: 'Invoice' });
assert.deepStrictEqual(parseQualified('new UserProfileController(', true), { member: 'UserProfileController' });
assert.deepStrictEqual(parseQualified('@Invoice', true), { member: 'Invoice' });
assert.deepStrictEqual(parseQualified('function checkPass', false), { member: 'checkPass' });
assert.deepStrictEqual(parseQualified('public static function checkPass(', false), { member: 'checkPass' });
assert.deepStrictEqual(parseQualified('class Invoice {', true), { member: 'Invoice' });

// Speed: 100k file names in well under a frame budget per keystroke.
const names = Array.from({ length: 100_000 }, (_, i) => `SomeLongishServiceName${i}Controller.php`);
const t0 = Date.now();
let hits = 0;
for (const n of names) if (score('slsc', n) !== undefined) hits++;
const ms = Date.now() - t0;
assert.strictEqual(hits, names.length);
console.log(`all fuzzy tests passed (100k scored in ${ms}ms)`);
