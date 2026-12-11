/**
 * Fast, dependency-free symbol extraction for the code index.
 *
 * This is deliberately regex + brace/indent tracking rather than a real parser:
 * it has to chew through tens of thousands of files in seconds on the extension
 * host. It recognises declarations (classes, interfaces, traits, enums,
 * functions, methods, constants, properties) and which type they belong to,
 * which is what Go to Class / Go to Symbol need.
 *
 * No `vscode` import here so it can be unit-tested and benchmarked in plain node.
 */

/** Mirrors vscode.SymbolKind numeric values. */
export const enum Kind {
  Module = 1,
  Namespace = 2,
  Class = 4,
  Method = 5,
  Property = 6,
  Field = 7,
  Constructor = 8,
  Enum = 9,
  Interface = 10,
  Function = 11,
  Variable = 12,
  Constant = 13,
  EnumMember = 21,
  Struct = 22,
}

export const CLASS_KINDS: ReadonlySet<number> = new Set([Kind.Class, Kind.Interface, Kind.Enum, Kind.Struct]);

export interface Sym {
  name: string;
  kind: Kind;
  /** Owning type for members, namespace/package for types. */
  container?: string;
  /** 0-based. */
  line: number;
  /** 0-based. */
  col: number;
}

type KindOf = Kind | ((m: RegExpExecArray) => Kind);

interface Rule {
  re: RegExp;
  kind: KindOf;
  /** Capture group holding the name. Default 1. */
  name?: number;
  /** Capture group holding an explicit container (e.g. Go receiver). */
  container?: number;
  /** 'type' = only directly inside a type body; 'top' = file level only; 'any' = anywhere. */
  scope?: 'type' | 'top' | 'any';
  /** The declaration opens a type body that later members belong to. */
  opensType?: boolean;
  /** Opens a type body but is not itself a symbol (Rust `impl X`, Swift `extension X`). */
  noSymbol?: boolean;
  /** Sets the namespace used as container for following types (PHP, C#). */
  namespace?: boolean;
}

interface BraceSpec {
  rules: Rule[];
  hashComments?: boolean;
  /** When a declaration is directly inside a type, use this kind instead of Function. */
  methodKind?: boolean;
}

const KEYWORDS = new Set([
  'if', 'for', 'foreach', 'while', 'switch', 'catch', 'return', 'function', 'new', 'else', 'elseif', 'do',
  'try', 'finally', 'throw', 'typeof', 'await', 'yield', 'sizeof', 'using', 'lock', 'when', 'synchronized',
  'super', 'this', 'match', 'fn', 'func', 'def', 'class', 'echo', 'print', 'require', 'include', 'list',
  'array', 'isset', 'unset', 'empty', 'assert', 'case', 'default', 'import', 'export', 'from', 'as', 'in',
  'of', 'with', 'is', 'not', 'and', 'or', 'var', 'let', 'const', 'static', 'public', 'private', 'protected',
  'get', 'set', 'async', 'void', 'null', 'true', 'false', 'self', 'parent', 'base', 'operator', 'where',
]);

const MODS_JAVA = '(?:(?:public|private|protected|internal|static|final|abstract|sealed|synchronized|native|default|override|virtual|async|extern|unsafe|new|partial|readonly|open|inline|suspend|operator|infix|tailrec|external|factory|const|late|transient|strictfp)\\s+)*';
const ANNOT = '(?:@[\\w.]+(?:\\([^)]*\\))?\\s+)*';

// ---------------------------------------------------------------- languages

const PHP: BraceSpec = {
  hashComments: true,
  rules: [
    { re: /^\s*namespace\s+([\w\\]+)/, kind: Kind.Namespace, namespace: true },
    {
      re: /^\s*(?:(?:abstract|final|readonly)\s+)*(class|interface|trait|enum)\s+(\w+)/,
      name: 2,
      opensType: true,
      kind: (m) => (m[1] === 'interface' ? Kind.Interface : m[1] === 'enum' ? Kind.Enum : Kind.Class),
    },
    { re: /^\s*(?:(?:public|protected|private|static|abstract|final)\s+)*function\s+&?(\w+)\s*\(/, kind: Kind.Method, scope: 'type' },
    { re: /^\s*function\s+&?(\w+)\s*\(/, kind: Kind.Function },
    { re: /^\s*(?:(?:public|protected|private|final)\s+)*const\s+(?:\w+\s+)?(\w+)\s*=/, kind: Kind.Constant, scope: 'type' },
    { re: /^\s*case\s+(\w+)\s*[;=]/, kind: Kind.EnumMember, scope: 'type' },
    {
      re: /^\s*(?:(?:public|protected|private|static|readonly|var)\s+)+(?:\??[\w\\|]+\s+)?\$(\w+)/,
      kind: Kind.Property,
      scope: 'type',
    },
    { re: /^\s*(?:const\s+(\w+)\s*=|define\(\s*['"](\w+)['"])/, kind: Kind.Constant, scope: 'top' },
  ],
};

const JS_TS: BraceSpec = {
  rules: [
    { re: /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+(\w+)/, kind: Kind.Class, opensType: true },
    { re: /^\s*(?:export\s+)?(?:declare\s+)?interface\s+(\w+)/, kind: Kind.Interface, opensType: true },
    { re: /^\s*(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+(\w+)/, kind: Kind.Enum, opensType: true },
    { re: /^\s*(?:export\s+)?(?:declare\s+)?type\s+(\w+)\s*(?:<[^=]*>)?\s*=/, kind: Kind.Interface },
    { re: /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*(\w+)/, kind: Kind.Function },
    {
      re: /^\s*(?:export\s+)?(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)?\s*(?::[^=]+)?=>|\w+\s*=>|\(\s*$)/,
      kind: Kind.Function,
      scope: 'top',
    },
    // Members, only directly inside a class/interface body.
    {
      re: /^\s*(?:(?:public|private|protected|static|async|readonly|override|abstract|get|set|declare)\s+)*\*?#?(\w+)\s*[?!]?\s*(?:<[^>]*>)?\s*\(/,
      kind: Kind.Method,
      scope: 'type',
    },
    {
      re: /^\s*(?:(?:public|private|protected|static|readonly|override)\s+)*#?(\w+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|\w+)\s*(?::[^=]+)?=>/,
      kind: Kind.Method,
      scope: 'type',
    },
    { re: /^\s*(?:(?:public|private|protected|static|readonly|declare|override)\s+)*#?(\w+)\s*[?!]?\s*[:=;]/, kind: Kind.Property, scope: 'type' },
    { re: /^\s*(\w+)\s*(?:=\s*[^,]+)?,?\s*$/, kind: Kind.EnumMember, scope: 'type' },
    // Top-level exported constants: `export const API_URL = ...`
    { re: /^\s*export\s+(?:const|let|var)\s+(\w+)/, kind: Kind.Constant, scope: 'top' },
  ],
};

const JAVA_LIKE: BraceSpec = {
  methodKind: true,
  rules: [
    { re: /^\s*(?:package|namespace)\s+([\w.]+)/, kind: Kind.Namespace, namespace: true },
    {
      re: new RegExp(`^\\s*${ANNOT}${MODS_JAVA}(?:data\\s+|enum\\s+(?=class)|annotation\\s+|value\\s+|companion\\s+|fun\\s+(?=interface))?(class|interface|enum|record|struct|object|@interface)\\s+(\\w+)`),
      name: 2,
      opensType: true,
      kind: (m) => (m[1] === 'interface' || m[1] === '@interface' ? Kind.Interface : m[1] === 'enum' ? Kind.Enum : m[1] === 'struct' ? Kind.Struct : Kind.Class),
    },
    { re: new RegExp(`^\\s*${ANNOT}${MODS_JAVA}fun\\s+(?:<[^>]*>\\s*)?(?:[\\w.<>?]+\\.)?(\\w+)\\s*\\(`), kind: Kind.Function },
    {
      re: new RegExp(`^\\s*${ANNOT}${MODS_JAVA}(?:[\\w<>\\[\\],.?]+(?:<[^()]*>)?\\s+)*(\\w+)\\s*(?:<[^>]*>)?\\s*\\([^;]*$`),
      kind: Kind.Method,
      scope: 'type',
    },
    { re: new RegExp(`^\\s*${ANNOT}${MODS_JAVA}(?:val|var)\\s+(\\w+)`), kind: Kind.Property, scope: 'type' },
    { re: /^\s*(?:(?:public|private|protected|internal)\s+)?(?:static\s+)?(?:final\s+|readonly\s+)?const\s+\w+\s+(\w+)\s*=/, kind: Kind.Constant, scope: 'type' },
    { re: /^\s*(?:public\s+|private\s+|protected\s+)?static\s+final\s+[\w<>\[\]]+\s+([A-Z_][A-Z0-9_]*)\s*=/, kind: Kind.Constant, scope: 'type' },
  ],
};

const DART: BraceSpec = {
  methodKind: true,
  rules: [
    {
      re: /^\s*(?:(?:abstract|sealed|base|final|interface)\s+)*(class|mixin|enum|extension\s+type)\s+(\w+)/,
      name: 2,
      opensType: true,
      kind: (m) => (m[1] === 'enum' ? Kind.Enum : Kind.Class),
    },
    { re: /^\s*extension\s+(\w+)\s+on\b/, kind: Kind.Class, opensType: true },
    { re: /^\s*typedef\s+(\w+)/, kind: Kind.Interface },
    {
      re: /^\s*(?:(?:static|external|factory|const|final|late)\s+)*(?:[\w<>?,\[\] ]+?\s+)?(?:get|set)\s+(\w+)/,
      kind: Kind.Property,
      scope: 'type',
    },
    {
      re: /^\s*(?:(?:static|external|factory|const|abstract)\s+)*(?:[\w<>?,.\[\] ]+?\s+)?([\w.]+)\s*(?:<[^>]*>)?\s*\([^;]*$/,
      kind: Kind.Method,
      scope: 'type',
    },
    { re: /^\s*(?:[\w<>?,\[\] ]+?\s+)?(\w+)\s*(?:<[^>]*>)?\s*\([^;=]*\)\s*(?:async\*?|sync\*)?\s*(?:\{|=>)/, kind: Kind.Function, scope: 'top' },
    { re: /^\s*(?:(?:static|final|const|late)\s+)+(?:[\w<>?,\[\]]+\s+)?(\w+)\s*[=;]/, kind: Kind.Field, scope: 'type' },
    { re: /^\s*(?:const|final)\s+(?:[\w<>?]+\s+)?(\w+)\s*=/, kind: Kind.Constant, scope: 'top' },
  ],
};

const RUST: BraceSpec = {
  methodKind: true,
  rules: [
    {
      re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait|union)\s+(\w+)/,
      name: 2,
      opensType: true,
      kind: (m) => (m[1] === 'trait' ? Kind.Interface : m[1] === 'enum' ? Kind.Enum : Kind.Struct),
    },
    { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?type\s+(\w+)/, kind: Kind.Interface },
    { re: /^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(?:[\w:<>, ]+\s+for\s+)?(?:[\w]+::)*(\w+)/, kind: Kind.Class, opensType: true, noSymbol: true },
    { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:const|async|unsafe|extern\s+"[^"]*")\s+)*fn\s+(\w+)/, kind: Kind.Function },
    { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+(?:mut\s+)?(\w+)\s*:/, kind: Kind.Constant },
    { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)/, kind: Kind.Module },
    { re: /^\s*macro_rules!\s*(\w+)/, kind: Kind.Function },
  ],
};

const SWIFT: BraceSpec = {
  methodKind: true,
  rules: [
    {
      re: /^\s*(?:@\w+\s+)*(?:(?:public|private|internal|fileprivate|open|final|indirect)\s+)*(class|struct|protocol|enum|actor)\s+(\w+)/,
      name: 2,
      opensType: true,
      kind: (m) => (m[1] === 'protocol' ? Kind.Interface : m[1] === 'enum' ? Kind.Enum : m[1] === 'struct' ? Kind.Struct : Kind.Class),
    },
    { re: /^\s*(?:(?:public|private|internal|fileprivate)\s+)?extension\s+(\w+)/, kind: Kind.Class, opensType: true, noSymbol: true },
    { re: /^\s*(?:@\w+\s+)*(?:(?:public|private|internal|fileprivate|open|final|static|class|override|mutating|nonmutating)\s+)*func\s+(\w+)/, kind: Kind.Function },
    { re: /^\s*(?:(?:public|private|internal|fileprivate|open|static|class|override|lazy|weak)\s+)*(?:var|let)\s+(\w+)/, kind: Kind.Property, scope: 'type' },
    { re: /^\s*case\s+(\w+)/, kind: Kind.EnumMember, scope: 'type' },
  ],
};

const RUBY: BraceSpec = {
  hashComments: true,
  rules: [
    { re: /^\s*class\s+(?:[\w]+::)*(\w+)/, kind: Kind.Class },
    { re: /^\s*module\s+(?:[\w]+::)*(\w+)/, kind: Kind.Module },
    { re: /^\s*def\s+(?:self\.)?(\w+[?!=]?)/, kind: Kind.Method },
    { re: /^\s*([A-Z][A-Z0-9_]+)\s*=/, kind: Kind.Constant },
  ],
};

const BRACE_LANGS: Record<string, BraceSpec> = {
  php: PHP,
  js: JS_TS, jsx: JS_TS, ts: JS_TS, tsx: JS_TS, mjs: JS_TS, cjs: JS_TS, mts: JS_TS, cts: JS_TS, vue: JS_TS, svelte: JS_TS,
  java: JAVA_LIKE, kt: JAVA_LIKE, kts: JAVA_LIKE, cs: JAVA_LIKE, scala: JAVA_LIKE, groovy: JAVA_LIKE,
  dart: DART,
  rs: RUST,
  swift: SWIFT,
  rb: RUBY,
};

export const INDEXED_EXTENSIONS = [...Object.keys(BRACE_LANGS), 'go', 'py'];

// ---------------------------------------------------------------- engine

/** Remove string literals and comments so braces can be counted. */
function stripCode(line: string, inBlock: boolean, hash: boolean): { code: string; inBlock: boolean } {
  let out = '';
  let i = 0;
  const n = line.length;
  while (i < n) {
    if (inBlock) {
      const end = line.indexOf('*/', i);
      if (end === -1) return { code: out, inBlock: true };
      i = end + 2;
      inBlock = false;
      continue;
    }
    const c = line[i];
    if (c === '/' && line[i + 1] === '/') break;
    if (c === '#' && hash && line[i + 1] !== '[') break;
    if (c === '/' && line[i + 1] === '*') {
      inBlock = true;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      out += c + c;
      i++;
      while (i < n && line[i] !== c) i += line[i] === '\\' ? 2 : 1;
      i++;
      continue;
    }
    out += c;
    i++;
  }
  return { code: out, inBlock };
}

interface TypeFrame {
  name: string;
  bodyDepth: number;
  opened: boolean;
}

function parseBraced(lines: string[], spec: BraceSpec): Sym[] {
  const out: Sym[] = [];
  const stack: TypeFrame[] = [];
  let depth = 0;
  let inBlock = false;
  let namespace: string | undefined;

  for (let lineNo = 0; lineNo < lines.length; lineNo++) {
    const raw = lines[lineNo];
    if (raw.length > 2000) continue; // minified / generated
    const stripped = stripCode(raw, inBlock, !!spec.hashComments);
    inBlock = stripped.inBlock;
    const code = stripped.code;
    const top = stack[stack.length - 1];
    const inTypeBody = !!top && top.opened && depth === top.bodyDepth;

    if (code.trim()) {
      for (const rule of spec.rules) {
        if (rule.scope === 'type' && !inTypeBody) continue;
        if (rule.scope === 'top' && depth !== 0) continue;
        const m = rule.re.exec(code);
        if (!m) continue;
        const name = m[rule.name ?? 1] ?? m[2];
        if (!name || KEYWORDS.has(name)) continue;
        if (rule.namespace) {
          namespace = name;
          break;
        }
        let kind = typeof rule.kind === 'function' ? rule.kind(m) : rule.kind;
        if (spec.methodKind && kind === Kind.Function && inTypeBody) kind = Kind.Method;
        if (kind === Kind.Method && top && name === top.name) kind = Kind.Constructor;
        if (!rule.noSymbol) {
          const container = rule.container
            ? m[rule.container]
            : rule.opensType
              ? (inTypeBody ? top!.name : namespace)
              : inTypeBody
                ? top!.name
                : kind === Kind.Function || kind === Kind.Constant
                  ? namespace
                  : undefined;
          out.push({ name, kind, container, line: lineNo, col: Math.max(0, raw.indexOf(name)) });
        }
        if (rule.opensType) {
          // A previous declaration that never opened a body (forward decl) is discarded.
          while (stack.length && !stack[stack.length - 1].opened) stack.pop();
          stack.push({ name, bodyDepth: depth + 1, opened: false });
        }
        break;
      }
    }

    for (let i = 0; i < code.length; i++) {
      const c = code[i];
      if (c === '{') {
        depth++;
        const t = stack[stack.length - 1];
        if (t && !t.opened && depth >= t.bodyDepth) t.opened = true;
      } else if (c === '}') {
        depth = Math.max(0, depth - 1);
        while (stack.length && stack[stack.length - 1].opened && depth < stack[stack.length - 1].bodyDepth) stack.pop();
      }
    }
    const t = stack[stack.length - 1];
    if (t && !t.opened && /;\s*$/.test(code)) stack.pop();
  }
  return out;
}

function parseGo(lines: string[]): Sym[] {
  const out: Sym[] = [];
  let block: 'type' | 'const' | 'var' | undefined;
  let pkg: string | undefined;
  const push = (name: string, kind: Kind, line: number, raw: string, container?: string) => {
    if (name !== '_') out.push({ name, kind, container, line, col: Math.max(0, raw.indexOf(name)) });
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    let m: RegExpExecArray | null;
    if (block) {
      if (/^\)/.test(raw)) {
        block = undefined;
        continue;
      }
      if ((m = /^\s+([A-Za-z_]\w*)\b(.*)$/.exec(raw)) && !/^\s*\/\//.test(raw)) {
        if (block === 'type') push(m[1], /\binterface\b/.test(m[2]) ? Kind.Interface : /\bstruct\b/.test(m[2]) ? Kind.Struct : Kind.Class, i, raw, pkg);
        else push(m[1], block === 'const' ? Kind.Constant : Kind.Variable, i, raw, pkg);
      }
      continue;
    }
    if ((m = /^package\s+(\w+)/.exec(raw))) pkg = m[1];
    else if ((m = /^func\s+\(\s*(?:\w+\s+)?\*?\s*(\w+)(?:\[[^\]]*\])?\s*\)\s*(\w+)/.exec(raw))) push(m[2], Kind.Method, i, raw, m[1]);
    else if ((m = /^func\s+(\w+)/.exec(raw))) push(m[1], Kind.Function, i, raw, pkg);
    else if ((m = /^(type|const|var)\s*\(\s*$/.exec(raw))) block = m[1] as 'type' | 'const' | 'var';
    else if ((m = /^type\s+(\w+)(?:\[[^\]]*\])?\s+(.*)$/.exec(raw)))
      push(m[1], /^interface\b/.test(m[2]) ? Kind.Interface : /^struct\b/.test(m[2]) ? Kind.Struct : Kind.Class, i, raw, pkg);
    else if ((m = /^(const|var)\s+(\w+)/.exec(raw))) push(m[2], m[1] === 'const' ? Kind.Constant : Kind.Variable, i, raw, pkg);
  }
  return out;
}

function parsePython(lines: string[]): Sym[] {
  const out: Sym[] = [];
  const classes: { name: string; indent: number }[] = [];
  let inDoc: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (inDoc) {
      if (raw.includes(inDoc)) inDoc = undefined;
      continue;
    }
    const trimmed = raw.trimStart();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const doc = /^(?:[rbuf]*)("""|''')/.exec(trimmed);
    if (doc && trimmed.indexOf(doc[1], doc.index + doc[0].length) === -1) {
      inDoc = doc[1];
      continue;
    }
    const indent = raw.length - trimmed.length;
    while (classes.length && indent <= classes[classes.length - 1].indent) classes.pop();
    const owner = classes[classes.length - 1];
    let m: RegExpExecArray | null;
    if ((m = /^class\s+(\w+)/.exec(trimmed))) {
      out.push({ name: m[1], kind: Kind.Class, container: owner?.name, line: i, col: indent + trimmed.indexOf(m[1]) });
      classes.push({ name: m[1], indent });
    } else if ((m = /^(?:async\s+)?def\s+(\w+)/.exec(trimmed))) {
      const isMethod = owner !== undefined && indent > owner.indent;
      out.push({ name: m[1], kind: isMethod ? (m[1] === '__init__' ? Kind.Constructor : Kind.Method) : Kind.Function, container: isMethod ? owner.name : undefined, line: i, col: indent + trimmed.indexOf(m[1]) });
    } else if (indent === 0 && (m = /^([A-Z][A-Z0-9_]+)\s*(?::[^=]+)?=/.exec(trimmed))) {
      out.push({ name: m[1], kind: Kind.Constant, line: i, col: 0 });
    }
  }
  return out;
}

export function extensionOf(path: string): string {
  const slash = path.lastIndexOf('/');
  const dot = path.lastIndexOf('.');
  return dot > slash ? path.slice(dot + 1).toLowerCase() : '';
}

export function isIndexable(path: string): boolean {
  if (path.endsWith('.min.js') || path.endsWith('.d.ts.map') || path.endsWith('.bundle.js')) return false;
  const ext = extensionOf(path);
  return ext === 'go' || ext === 'py' || ext in BRACE_LANGS;
}

/** Extract symbols from a file's text. `path` decides the language. */
export function extractSymbols(path: string, text: string): Sym[] {
  const ext = extensionOf(path);
  // Skip minified bundles: few lines, lots of bytes.
  if (text.length > 20_000) {
    const sample = text.slice(0, 20_000);
    let newlines = 0;
    for (let i = sample.indexOf('\n'); i !== -1 && newlines < 20; i = sample.indexOf('\n', i + 1)) newlines++;
    if (newlines < 20) return [];
  }
  const lines = text.split(/\r?\n/);
  if (ext === 'go') return parseGo(lines);
  if (ext === 'py') return parsePython(lines);
  const spec = BRACE_LANGS[ext];
  return spec ? parseBraced(lines, spec) : [];
}
