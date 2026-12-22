'use strict';
// Runtime for Just Loot combat code transpiled from Hermes bytecode by tools/hbc2js.py.
// Every game function is compiled lazily (on first call) from data/fns.txt.gz.
const fs = require('fs');
const path = require('path');

function createRuntime(dir, opts = {}) {
  const zlib = require('zlib');
  const os = require('os');
  const readGz = (name) => zlib.gunzipSync(fs.readFileSync(path.join(dir, name)));
  const S = JSON.parse(readGz('strings.json.gz').toString('utf8'));
  const rawMeta = JSON.parse(readGz('meta.json.gz').toString('utf8'));

  // The transpiled source is 41 MB and only a few hundred of its ~40k
  // functions are ever compiled, so it is unpacked to a scratch file once
  // and read slice by slice instead of being held in memory as a Buffer.
  // Saves ~40 MB of resident memory per worker; the reads are synchronous
  // but happen only on a function's first call.
  // The file name carries a hash of the packed data, so after a game
  // update (new data/fns.txt.gz) the old unpacked copy is never reused
  // with the new index - that mixes two bundles and breaks compiling.
  const codePath = (() => {
    const gzCode = fs.readFileSync(path.join(dir, 'fns.txt.gz'));
    const codeKey = require('crypto').createHash('md5').update(gzCode).digest('hex').slice(0, 12);
    const file = path.join(os.tmpdir(), `just-build-fns-${codeKey}.txt`);
    try {
      if (fs.statSync(file).size > 0) return file;
    } catch (e) { /* not unpacked yet */ }
    // Written under a temporary name and renamed, so a worker that dies
    // mid-write never leaves a short file behind for the next one.
    // worker_threads share one pid, so the name also carries the thread id
    // and a random part; when several unpack at once the first rename wins
    // and the others (on Windows the target may already be open) keep it.
    const threadId = (() => { try { return require('worker_threads').threadId; } catch (e) { return 0; } })();
    const tmp = `${file}.${process.pid}-${threadId}-${require('crypto').randomBytes(4).toString('hex')}.tmp`;
    const code = zlib.gunzipSync(gzCode);
    fs.writeFileSync(tmp, code);
    try {
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* already gone */ }
      let size = -1;
      try { size = fs.statSync(file).size; } catch (e2) { /* missing */ }
      if (size !== code.length) throw e;
    }
    return file;
  })();
  const codeFd = fs.openSync(codePath, 'r');
  const readSlice = (off, len) => {
    const buf = Buffer.allocUnsafe(len);
    fs.readSync(codeFd, buf, 0, len, off);
    return buf.toString('utf8');
  };

  // index as a flat Int32Array (offset, length per function) and names in
  // one plain array: the parsed JSON held the same data as ~40k small
  // JS arrays, which cost an order of magnitude more.
  const fnCount = rawMeta.index.length;
  const index = new Int32Array(fnCount * 2);
  const fnNames = new Array(fnCount);
  const fnArgc = new Int32Array(fnCount);
  for (let i = 0; i < fnCount; i++) {
    const entry = rawMeta.index[i] || [0, 0];
    index[i * 2] = entry[0] | 0;
    index[i * 2 + 1] = entry[1] | 0;
    const m = rawMeta.meta[i];
    fnNames[i] = m && m[0] ? String(m[0]) : '';
    fnArgc[i] = m && m[1] ? m[1] | 0 : 0;
  }
  const meta = { get length() { return fnCount; } };
  rawMeta.meta = null;
  rawMeta.index = null;

  const FN = new Array(fnCount);
  const G = opts.global || globalThis;
  const EMPTY = Symbol('EMPTY');
  const stats = { compiled: 0 };

  function getFN(fid) {
    let f = FN[fid];
    if (f) return f;
    f = compileFN(fid);
    FN[fid] = f;
    return f;
  }
  function compileFN(fid) {
    let f;
    const off = index[fid * 2];
    const len = index[fid * 2 + 1];
    if (!len) throw new Error('function ' + fid + ' not transpiled');
    const src = readSlice(off, len);
    try {
      f = FACTORY(src, 'fn' + fid + '_' + String(fnNames[fid]).replace(/[^\w$]/g, '_') + '.js');
    } catch (e) {
      throw new Error('compile failed fn ' + fid + ' (' + fnNames[fid] + '): ' + e.message);
    }
    stats.compiled++;
    return f;
  }

  // ---------- helpers ----------
  function envUp(env, n) { while (n-- > 0) env = env.p; return env; }
  function isObj(v) { return (typeof v === 'object' && v !== null) || typeof v === 'function'; }
  function coerceThis(v) { return (v === undefined || v === null) ? G : Object(v); }
  function inc(v) { return (typeof v === 'bigint') ? v + 1n : +v + 1; }
  function dec(v) { return (typeof v === 'bigint') ? v - 1n : +v - 1; }
  function toNumeric(v) { const p = (typeof v === 'object' && v !== null) ? v.valueOf() : v; return typeof p === 'bigint' ? p : +v; }
  function toPropertyKey(v) { return typeof v === 'symbol' ? v : (isObj(v) ? String(v) : (typeof v === 'number' ? v : String(v))); }
  function getp(o, k) {
    if (o === undefined || o === null) {
      throw new TypeError('Cannot read property ' + String(k) + ' of ' + o);
    }
    return o[k];
  }
  function tryGet(o, k) {
    // (one lookup when the value is there - nearly always: globals)
    const v = o[k];
    if (v === undefined && !(k in o)) throw new ReferenceError("Property '" + k + "' doesn't exist");
    return v;
  }
  function putLoose(o, k, v) { if (o === undefined || o === null) throw new TypeError('Cannot set property ' + String(k) + ' of ' + o); o[k] = v; }
  function putStrict(o, k, v) {
    if (o === undefined || o === null) throw new TypeError('Cannot set property ' + String(k) + ' of ' + o);
    if (!isObj(o)) return;
    if (!Reflect.set(o, k, v)) throw new TypeError('Cannot assign to read-only property ' + String(k));
  }
  // A plain assignment where it does exactly what defineProperty would: an
  // enumerable data property not there yet, on an extensible object whose
  // prototype is Object.prototype or null (no setter or read-only property
  // to run into; '__proto__' excluded). defineProperty on every object
  // literal key cost ~25% of a Dungeons run and leaves the objects in
  // V8's slow dictionary mode (every later read slower too).
  const OBJ_PROTO = Object.prototype;
  const hasOwn = Object.prototype.hasOwnProperty;
  function defOwn(o, k, v, en) {
    if (en && k !== '__proto__' && typeof k !== 'symbol') {
      const p = Object.getPrototypeOf(o);
      if (p === OBJ_PROTO || p === null) {
        if (!hasOwn.call(o, k)) { if (Object.isExtensible(o)) { o[k] = v; return; } }
        else {
          // (already there as a plain writable, enumerable, configurable
          // value - the spread of two objects with the same key)
          const d = Object.getOwnPropertyDescriptor(o, k);
          if (d.writable && d.enumerable && d.configurable) { o[k] = v; return; }
        }
      }
    }
    Object.defineProperty(o, k, { value: v, writable: true, enumerable: en, configurable: true });
  }
  function defGS(o, k, g, s, en) {
    const d = { enumerable: en, configurable: true };
    if (g !== undefined) d.get = g;
    if (s !== undefined) d.set = s;
    Object.defineProperty(o, k, d);
  }
  function putSlot(o, idx, v) {
    const keys = Object.getOwnPropertyNames(o).filter((k) => !/^(0|[1-9]\d*)$/.test(k));
    o[keys[idx]] = v;
  }
  function delp(o, k, strict) {
    const r = Reflect.deleteProperty(Object(o), k);
    if (!r && strict) throw new TypeError('Cannot delete property');
    return r;
  }
  function privGet(o, s) { if (!Object.prototype.hasOwnProperty.call(o, s)) throw new TypeError('private field'); return o[s]; }
  function privPut(o, s, v) { if (!Object.prototype.hasOwnProperty.call(o, s)) throw new TypeError('private field'); o[s] = v; }
  function privHas(o, s) { if (!isObj(o)) throw new TypeError('private in'); return Object.prototype.hasOwnProperty.call(o, s); }
  function isIn(k, o) { if (!isObj(o)) throw new TypeError("right operand of 'in' is not an object"); return k in o; }
  function protoChainHas(o, proto) {
    if (!isObj(o)) return false;
    let p = Object.getPrototypeOf(o);
    while (p !== null) { if (p === proto) return true; p = Object.getPrototypeOf(p); }
    return false;
  }
  function typeOfIs(v, mask) {
    let bit;
    if (v === undefined) bit = 0;
    else if (v === null) bit = 8;
    else switch (typeof v) {
      case 'object': bit = 1; break;
      case 'string': bit = 2; break;
      case 'symbol': bit = 3; break;
      case 'boolean': bit = 4; break;
      case 'number': bit = 5; break;
      case 'bigint': bit = 6; break;
      case 'function': bit = 7; break;
      default: bit = 1;
    }
    return (mask & (1 << bit)) !== 0;
  }
  function mkObj(ks, vs) {
    const o = {};
    for (let i = 0; i < ks.length; i++) o[ks[i]] = vs[i];
    return o;
  }
  function newObjP(p) {
    return Object.create(p === null ? null : (isObj(p) ? p : Object.prototype));
  }
  function mkObjP(p, ks, vs) { const o = newObjP(p); for (let i = 0; i < ks.length; i++) o[ks[i]] = vs[i]; return o; }
  function pnames(o) {
    if (o === undefined || o === null) return undefined;
    const out = [];
    for (const k in o) out.push(k);
    return out;
  }
  function mkArguments(args) { return Array.prototype.slice.call(args); }

  // ---------- closures ----------
  const CLOSURE = Symbol('hclosure');
  // A closure made by a factory compiled once per function: its name (a
  // property key's name) and length (its parameter list) come from the
  // syntax, not from defineProperty - which left every closure in V8's
  // slow dictionary mode, and every call through it slower.
  const CLOSURE_FACTORY = new Array(fnCount);
  function closureFactory(fid) {
    let mk = CLOSURE_FACTORY[fid];
    if (mk) return mk;
    const name = JSON.stringify(fnNames[fid] || '');
    const params = [];
    for (let i = 0; i < Math.max(0, fnArgc[fid] - 1); i++) params.push('p' + i);
    // (arguments: every argument passed, as the rest parameter had them;
    // strict as this file, so `this` is passed as it is)
    mk = new Function('getFN', 'fid', 'env', 'slice',
      '"use strict"; const f = ({ ' + name + ': function (' + params.join(', ') + ') { return getFN(fid)(this, new.target, slice.call(arguments), env, f); } })[' + name + ']; return f;');
    CLOSURE_FACTORY[fid] = mk;
    return mk;
  }
  const arraySlice = Array.prototype.slice;
  function mkClosure(fid, env) {
    const f = closureFactory(fid)(getFN, fid, env, arraySlice);
    f.__fid = fid; f.__env = env;
    f[CLOSURE] = 1;
    // (set on every closure, so call() reads an own property - a missing
    // one is looked up the whole prototype chain on every call)
    f.__isClass = false;
    return f;
  }
  function mkClass(fid, env, sup, derived) {
    const f = mkClosure(fid, env);
    f.__derived = derived;
    let protoParent = Object.prototype;
    if (derived) {
      if (sup === null) { protoParent = null; }
      else {
        protoParent = sup.prototype;
        Object.setPrototypeOf(f, sup);
      }
    }
    const home = Object.create(protoParent);
    Object.defineProperty(home, 'constructor', { value: f, writable: true, enumerable: false, configurable: true });
    Object.defineProperty(f, 'prototype', { value: home, writable: false, enumerable: false, configurable: false });
    f.__isClass = true;
    return [f, home];
  }
  function mkGenerator(fid, env) {
    const inner = mkClosure(fid, env);
    const gen = {
      next(v) { return inner.call(undefined, 0, v); },
      throw(v) { return inner.call(undefined, 1, v); },
      return(v) { return inner.call(undefined, 2, v); },
      [Symbol.iterator]() { return this; },
    };
    Object.setPrototypeOf(gen, GenProto);
    return gen;
  }
  const GenProto = Object.getPrototypeOf(function* () {}).prototype;

  function call(f, t, a) {
    if (typeof f !== 'function') {
      throw new TypeError(String(f && f.toString ? '' : f) + ' is not a function');
    }
    if (f.__fid !== undefined && !f.__isClass) return getFN(f.__fid)(t, undefined, a, f.__env, f);

    return Reflect.apply(f, t, a);
  }
  function createThis(f) {
    if (typeof f !== 'function') throw new TypeError('not a constructor');
    if (f.__fid !== undefined) {
      if (f.__derived) return EMPTY;
      const p = f.prototype;
      return Object.create(isObj(p) ? p : Object.prototype);
    }
    return undefined;
  }
  function createThisSuper(sup, nt) {
    if (typeof sup === 'function' && sup.__fid !== undefined) {
      if (sup.__derived) return EMPTY;
      const p = nt.prototype;
      return Object.create(isObj(p) ? p : Object.prototype);
    }
    return undefined;
  }
  function construct(f, t, a, nt) {
    if (typeof f !== 'function') throw new TypeError('not a constructor');
    if (f.__fid !== undefined) {
      return getFN(f.__fid)(t, nt, a, f.__env, f);
    }
    return Reflect.construct(f, a, nt);
  }

  // ---------- iterators ----------
  const ArrayIter = Array.prototype[Symbol.iterator];
  function iterBegin(src) {
    if (Array.isArray(src) && src[Symbol.iterator] === ArrayIter) return [0, src];
    const m = src == null ? undefined : src[Symbol.iterator];
    if (typeof m !== 'function') throw new TypeError('not iterable');
    const it = m.call(src);
    if (!isObj(it)) throw new TypeError('iterator is not an object');
    return [it, it.next];
  }
  function iterNext(it, src) {
    if (it === undefined) return [undefined, undefined];
    if (typeof it === 'number') {
      if (it < src.length) return [src[it], it + 1];
      return [undefined, undefined];
    }
    const n = src.call(it);
    if (!isObj(n)) throw new TypeError('iterator result is not an object');
    if (n.done) return [undefined, undefined];
    return [n.value, it];
  }
  function iterClose(it, ignore) {
    if (!isObj(it)) return;
    try {
      const r = it.return;
      if (r !== undefined && r !== null) r.call(it);
    } catch (e) { if (!ignore) throw e; }
  }

  // ---------- builtins ----------
  function B_throwTypeError(_, a) { throw new TypeError(a[0]); }
  function B_copyDataProperties(_, a) {
    const [target, source, excluded] = a;
    if (!isObj(target)) return undefined;
    if (source === null || source === undefined) return target;
    const from = Object(source);
    const ex = excluded !== undefined && excluded !== null ? excluded : null;
    // (Object.keys: the enumerable string keys in Reflect.ownKeys order,
    // then the enumerable symbols - the same keys, cheaper)
    for (const k of Object.keys(from)) {
      if (ex && hasOwn.call(ex, k)) continue;
      defOwn(target, k, from[k], true);
    }
    for (const k of Object.getOwnPropertySymbols(from)) {
      if (ex && hasOwn.call(ex, k)) continue;
      if (Object.prototype.propertyIsEnumerable.call(from, k)) defOwn(target, k, from[k], true);
    }
    return target;
  }
  function B_copyRestArgs(callerArgs, a) {
    const from = a[0];
    if (typeof from !== 'number') return undefined;
    return Array.prototype.slice.call(callerArgs, from >>> 0);
  }
  function B_arraySpread(_, a) {
    const [target, source, nextIndex] = a;
    let i = nextIndex;
    for (const v of source) { target[i++] = v; }
    return i;
  }
  function B_apply(_, a) {
    const [fn, arr, thisVal] = a;
    if (typeof fn !== 'function') throw new TypeError('is not a function');
    if (a.length === 2) {
      const t = createThis(fn);
      const r = construct(fn, t, Array.from(arr), fn);
      return (t === undefined || isObj(r)) ? r : t;
    }
    return call(fn, thisVal, Array.from(arr));
  }
  function B_applyArguments(callerArgs, a) {
    const [fn, thisVal, newTarget] = a;
    const args = Array.prototype.slice.call(callerArgs);
    if (newTarget !== undefined) return construct(fn, thisVal, args, newTarget);
    return call(fn, thisVal, args);
  }
  function B_exp(_, a) { return a[0] ** a[1]; }
  const templateCache = new Map();
  function B_getTemplateObject(_, a) {
    const [id, dup, ...rest] = a;
    if (templateCache.has(id)) return templateCache.get(id);
    let cooked, raw;
    if (dup) { raw = rest; cooked = rest.slice(); }
    else { const n = rest.length / 2; raw = rest.slice(0, n); cooked = rest.slice(n); }
    Object.defineProperty(cooked, 'raw', { value: Object.freeze(raw) });
    Object.freeze(cooked);
    templateCache.set(id, cooked);
    return cooked;
  }
  function spawnAsync(genFn, self, args) {
    return new Promise((resolve, reject) => {
      let gen;
      try { gen = genFn.apply(self, args ? Array.from(args) : []); } catch (e) { reject(e); return; }
      function step(m, v) {
        let r;
        try { r = gen[m](v); } catch (e) { reject(e); return; }
        if (r.done) resolve(r.value);
        else Promise.resolve(r.value).then((x) => step('next', x), (e) => step('throw', e));
      }
      step('next', undefined);
    });
  }
  function B_spawnAsync(_, a) { return spawnAsync(a[0], a[1], a[2]); }
  function BUILTIN_CLOSURE(id) {
    if (id === 57) return spawnAsync;
    if (id === 55) return Function.prototype.apply;
    if (id === 56) return Function.prototype.call;
    throw new Error('unsupported builtin closure ' + id);
  }
  function isBuiltin(v, id) {
    if (id === 55) return v === Function.prototype.apply;
    if (id === 56) return v === Function.prototype.call;
    return false;
  }

  const helperNames = ['S', 'G', 'EMPTY', 'envUp', 'isObj', 'coerceThis', 'inc', 'dec', 'toNumeric', 'toPropertyKey',
    'getp', 'tryGet', 'putLoose', 'putStrict', 'defOwn', 'defGS', 'putSlot', 'delp', 'privGet', 'privPut', 'privHas',
    'isIn', 'protoChainHas', 'typeOfIs', 'mkObj', 'mkObjP', 'newObjP', 'pnames', 'mkArguments', 'mkClosure', 'mkClass',
    'mkGenerator', 'call', 'createThis', 'createThisSuper', 'construct', 'iterBegin', 'iterNext', 'iterClose',
    'B_throwTypeError', 'B_copyDataProperties', 'B_copyRestArgs', 'B_arraySpread', 'B_apply', 'B_applyArguments',
    'B_exp', 'B_getTemplateObject', 'B_spawnAsync', 'BUILTIN_CLOSURE', 'isBuiltin'];
  const helperVals = [S, G, EMPTY, envUp, isObj, coerceThis, inc, dec, toNumeric, toPropertyKey,
    getp, tryGet, putLoose, putStrict, defOwn, defGS, putSlot, delp, privGet, privPut, privHas,
    isIn, protoChainHas, typeOfIs, mkObj, mkObjP, newObjP, pnames, mkArguments, mkClosure, mkClass,
    mkGenerator, call, createThis, createThisSuper, construct, iterBegin, iterNext, iterClose,
    B_throwTypeError, B_copyDataProperties, B_copyRestArgs, B_arraySpread, B_apply, B_applyArguments,
    B_exp, B_getTemplateObject, B_spawnAsync, BUILTIN_CLOSURE, isBuiltin];
  const factoryMaker = new Function(...helperNames, 'return function(src, url){ return eval("(" + src + ")\\n//# sourceURL=" + url); };');
  const FACTORY = factoryMaker(...helperVals);

  function runGlobal() {
    const f = mkClosure(0, undefined);
    return f.call(G);
  }

  // Replaces the game functions with this name by impl(thisv, args).
  // For callers that never read the combat log (the optimizer stubs its
  // translations, which take over half of a fight's time).
  // argc (optional) picks one of several functions sharing a name.
  // impl(thisv, args, orig, nt, env, self): orig(thisv, nt, args, env,
  // self) runs the function it replaced (one function, made once).
  function overrideFn(name, impl, argc) {
    let n = 0;
    for (let i = 0; i < fnCount; i++) {
      if (fnNames[i] === name && (argc == null || fnArgc[i] === argc)) {
        // (the original, compiled on first use: FN[i] is the override now)
        let prev = FN[i] || null;
        const orig = (t, n2, a, e, sf) => (prev || (prev = compileFN(i)))(t, n2, a, e, sf);
        FN[i] = (thisv, nt, args, env, self) => impl(thisv, args, orig, nt, env, self);
        n++;
      }
    }
    return n;
  }

  return { S, meta, getFN, mkClosure, runGlobal, stats, G, EMPTY, overrideFn };
}

module.exports = { createRuntime };
