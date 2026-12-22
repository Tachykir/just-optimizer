#!/usr/bin/env python3
"""Transpile Hermes bytecode (v98 / v99) into JS functions runnable by runtime.js.

Output:
  out/strings.json   - string table
  out/fns.js         - concatenated function sources, one per line: "fid\\tsource"
  out/meta.json      - per function: name, params, flags
"""
import sys, os, json, struct, logging
logging.disable(logging.WARNING)
from hermes_dec.parsers.hbc_file_parser import HBCReader
from hermes_dec.parsers.hbc_bytecode_parser import parse_hbc_bytecode
from hermes_dec.parsers.serialized_literal_parser import TagType, SLPValue
from io import BytesIO

SRC = sys.argv[1] if len(sys.argv) > 1 else 'main.hbc'
OUT = sys.argv[2] if len(sys.argv) > 2 else 'out'
os.makedirs(OUT, exist_ok=True)

import ctypes as _ct
_orig_large = HBCReader.get_large_func_header_reader
def _large(self):
    cls = _orig_large(self)
    # v98 pads the large header to 40 bytes (a byte before the flags, three
    # after); v99 packs it into 36 bytes, as hermes-dec reads it
    if self.header.version == 98:
        fields = []
        for f in cls._fields_:
            if f[0] == 'prohibitInvoke':
                fields.append(('_pad0', _ct.c_uint8))
            fields.append(f)
        fields.append(('_pad1', _ct.c_uint8, 8))
        fields.append(('_pad2', _ct.c_uint16))
        class Fixed(_ct.LittleEndianStructure):
            _pack_ = True
            _layout_ = 'ms'
            _fields_ = fields
        return Fixed
    return cls
HBCReader.get_large_func_header_reader = _large

r = HBCReader()
r.read_whole_file(open(SRC, 'rb'))
S = r.strings
data = open(SRC, 'rb').read()
FH = r.function_headers
LV = r.literal_values


def slp(buf, off, n):
    """Decode n literal values starting at off (signed ints, undefined tag v98)."""
    b = BytesIO(buf[off:])
    out = []
    while len(out) < n:
        t = b.read(1)
        if not t:
            break
        t = t[0]
        tag = (t >> 4) & 7
        if t >> 7:
            ln = ((t & 15) << 8) | b.read(1)[0]
        else:
            ln = t & 15
        for _ in range(ln):
            if tag == 0: out.append(('null', None))
            elif tag == 1: out.append(('bool', True))
            elif tag == 2: out.append(('bool', False))
            elif tag == 6: out.append(('undef', None))
            elif tag == 3: out.append(('num', struct.unpack('<d', b.read(8))[0]))
            elif tag == 4: out.append(('str', int.from_bytes(b.read(4), 'little')))
            elif tag == 5: out.append(('str', int.from_bytes(b.read(2), 'little')))
            elif tag == 7: out.append(('num', struct.unpack('<i', b.read(4))[0]))
            else: raise ValueError(tag)
    return out[:n]


# shape table raw keys
shape_keys = []
import ctypes
reader_cls = r.get_shape_table_entry_reader()
# re-read shape entries: they sit right after object key buffer; reuse parser logic
# by recomputing from r.object_keys and the entries stored during parse
# (hermes-dec didn't keep entries, so parse again)
def _shape_entries():
    f = open(SRC, 'rb')
    rr = HBCReader()
    # monkeypatch read_arrays to capture entries
    orig = HBCReader.read_arrays
    cap = {}
    def patched(self):
        self.align_over_padding()
        self.literal_values = self.file_buffer.read(self.header.literalValueBufferSize)
        self.align_over_padding()
        self.object_keys = self.file_buffer.read(self.header.objKeyBufferSize)
        self.align_over_padding()
        ents = (self.get_shape_table_entry_reader() * self.header.objShapeTableCount)()
        self.file_buffer.readinto(ents)
        cap['e'] = [(e.key_buffer_offset, e.num_props) for e in ents]
        self.object_shape_keys = []
    HBCReader.read_arrays = patched
    rr.read_whole_file(f)
    HBCReader.read_arrays = orig
    return cap['e'], rr.object_keys
_ents, OK = _shape_entries()
for off, n in _ents:
    shape_keys.append(slp(OK, off, n))


def js_str(s):
    return json.dumps(s)


def lit(v):
    k, x = v
    if k == 'null': return 'null'
    if k == 'undef': return 'undefined'
    if k == 'bool': return 'true' if x else 'false'
    if k == 'num': return num(x)
    if k == 'str': return 'S[%d]' % x
    raise ValueError(k)


def num(x):
    if isinstance(x, int): return str(x)
    if x != x: return 'NaN'
    if x == float('inf'): return 'Infinity'
    if x == float('-inf'): return '-Infinity'
    if x == 0 and struct.pack('>d', x)[0] & 0x80: return '-0'
    return repr(x)


def key_js(v):
    k, x = v
    if k == 'str': return 'S[%d]' % x
    if k == 'num': return num(x)
    raise ValueError(v)


SWITCH_TABLE_CACHE = {}


def string_switch(fid, pos, a3, n):
    off = FH[fid].offset
    base = (off + pos + a3 + 3) & ~3
    v = struct.unpack_from('<%dI' % (2 * n), data, base)
    return [(v[2 * k], pos + struct.unpack('<i', struct.pack('<I', v[2 * k + 1]))[0]) for k in range(n)]


def uint_switch(fid, pos, a2, mn, mx):
    off = FH[fid].offset
    base = (off + pos + a2 + 3) & ~3
    cnt = mx - mn + 1
    v = struct.unpack_from('<%di' % cnt, data, base)
    return [pos + x for x in v]


BUILTIN_CALL = {44: 'B_throwTypeError', 46: 'B_copyDataProperties', 47: 'B_copyRestArgs',
                48: 'B_arraySpread', 49: 'B_apply', 50: 'B_applyArguments',
                53: 'B_exp', 41: 'B_getTemplateObject', 57: 'B_spawnAsync'}


def bid(x):
    """Builtin id in v98 numbering. v99 put setFunctionName at 55, so the
    builtins from 55 on moved up by one (functionPrototypeApply 56, Call 57,
    spawnAsync 58). setFunctionName itself comes back as -55."""
    if r.header.version >= 99:
        if x == 55: return -55
        if x > 55: return x - 1
    return x


JCOND = {'JLess', 'JNotLess', 'JLessEqual', 'JNotLessEqual', 'JGreater', 'JNotGreater',
         'JGreaterEqual', 'JNotGreaterEqual', 'JEqual', 'JNotEqual', 'JStrictEqual', 'JStrictNotEqual'}


def _jbase(n):
    if n.endswith('Long'):
        n = n[:-4]
    if n in ('JLessN', 'JNotLessN', 'JLessEqualN', 'JNotLessEqualN'):
        n = n[:-1]
    return n


def transpile(fid):
    fh = FH[fid]
    fs = fh.frameSize
    insts = list(parse_hbc_bytecode(fh, r))
    handlers = r.function_id_to_exc_handlers.get(fid, [])
    targets = {0}
    for h in handlers:
        targets.add(h.target)
    body = []
    lits = {}  # reg -> shape keys (for PutOwnBySlotIdx)
    maxreg = fs

    def R(i):
        return 'r%d' % i

    def outargs(argc):
        # this = frame-8 ; args frame-9 ... ; argc includes this
        regs = [fs - 8 - k for k in range(argc)]
        return regs[0], regs[1:]

    pre_targets = {0} | {h.target for h in handlers}
    for ins in insts:
        nn = ins.inst.name
        if nn.startswith('J') and getattr(ins.inst.operands[0].operand_type, 'name', '') in ('Addr8', 'Addr32'):
            pre_targets.add(ins.original_pos + ins.arg1)
        elif nn == 'UIntSwitchImm':
            pre_targets.update(uint_switch(fid, ins.original_pos, ins.arg2, ins.arg4, ins.arg5))
            pre_targets.add(ins.original_pos + ins.arg3)
        elif nn == 'StringSwitchImm':
            pre_targets.update(t for _, t in string_switch(fid, ins.original_pos, ins.arg3, ins.arg5))
            pre_targets.add(ins.original_pos + ins.arg4)
    ops = []
    for ins in insts:
        if ins.original_pos in pre_targets:
            lits.clear()
        n = ins.inst.name
        a = [getattr(ins, 'arg%d' % i, None) for i in range(1, 7)]
        p = ins.original_pos
        nxt = ins.next_pos
        o = None
        J = lambda off: p + off

        def jmp(cond, off):
            t = p + off
            targets.add(t)
            return 'if (%s) { ip = %d; continue; }' % (cond, t)

        if n in ('Mov', 'MovLong'): o = '%s = %s;' % (R(a[0]), R(a[1]))
        elif n == 'LoadConstUndefined': o = '%s = undefined;' % R(a[0])
        elif n == 'LoadConstNull': o = '%s = null;' % R(a[0])
        elif n == 'LoadConstTrue': o = '%s = true;' % R(a[0])
        elif n == 'LoadConstFalse': o = '%s = false;' % R(a[0])
        elif n == 'LoadConstZero': o = '%s = 0;' % R(a[0])
        elif n == 'LoadConstEmpty': o = '%s = EMPTY;' % R(a[0])
        elif n in ('LoadConstUInt8', 'LoadConstInt'): o = '%s = %d;' % (R(a[0]), a[1])
        elif n == 'LoadConstDouble': o = '%s = %s;' % (R(a[0]), num(a[1]))
        elif n in ('LoadConstString', 'LoadConstStringLongIndex'): o = '%s = S[%d];' % (R(a[0]), a[1])
        elif n in ('LoadConstBigInt', 'LoadConstBigIntLongIndex'): o = '%s = BigInt("%d");' % (R(a[0]), r.bigint_values[a[1]])
        elif n in ('LoadParam', 'LoadParamLong'):
            o = ('%s = thisv;' % R(a[0])) if a[1] == 0 else ('%s = args[%d];' % (R(a[0]), a[1] - 1))
        elif n == 'LoadThisNS': o = '%s = coerceThis(thisv);' % R(a[0])
        elif n == 'CoerceThisNS': o = '%s = coerceThis(%s);' % (R(a[0]), R(a[1]))
        elif n == 'GetNewTarget': o = '%s = nt;' % R(a[0])
        elif n == 'GetGlobalObject': o = '%s = G;' % R(a[0])
        elif n == 'DeclareGlobalVar': o = 'if (!(S[%d] in G)) G[S[%d]] = undefined;' % (a[0], a[0])
        # arithmetic
        elif n in ('Add', 'AddN', 'AddS'): o = '%s = %s + %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n in ('Sub', 'SubN'): o = '%s = %s - %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n in ('Mul', 'MulN'): o = '%s = %s * %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n in ('Div', 'DivN'): o = '%s = %s / %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'Mod': o = '%s = %s %% %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'LShift': o = '%s = %s << %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'RShift': o = '%s = %s >> %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'URshift': o = '%s = %s >>> %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'BitAnd': o = '%s = %s & %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'BitOr': o = '%s = %s | %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'BitXor': o = '%s = %s ^ %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'BitNot': o = '%s = ~%s;' % (R(a[0]), R(a[1]))
        elif n == 'Negate': o = '%s = -%s;' % (R(a[0]), R(a[1]))
        elif n == 'Not': o = '%s = !%s;' % (R(a[0]), R(a[1]))
        elif n == 'Inc': o = '%s = inc(%s);' % (R(a[0]), R(a[1]))
        elif n == 'Dec': o = '%s = dec(%s);' % (R(a[0]), R(a[1]))
        elif n == 'TypeOf': o = '%s = typeof %s;' % (R(a[0]), R(a[1]))
        elif n == 'Eq': o = '%s = %s == %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'Neq': o = '%s = %s != %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'StrictEq': o = '%s = %s === %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'StrictNeq': o = '%s = %s !== %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'Less': o = '%s = %s < %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'LessEq': o = '%s = %s <= %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'Greater': o = '%s = %s > %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'GreaterEq': o = '%s = %s >= %s;' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'InstanceOf': o = '%s = protoChainHas(%s, %s);' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'IsIn': o = '%s = isIn(%s, %s);' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'TypeOfIs': o = '%s = typeOfIs(%s, %d);' % (R(a[0]), R(a[1]), a[2])
        elif n == 'ToNumber': o = '%s = +%s;' % (R(a[0]), R(a[1]))
        elif n == 'ToNumeric': o = '%s = toNumeric(%s);' % (R(a[0]), R(a[1]))
        elif n == 'ToInt32': o = '%s = %s | 0;' % (R(a[0]), R(a[1]))
        elif n == 'ToUint32': o = '%s = %s >>> 0;' % (R(a[0]), R(a[1]))
        elif n == 'AddEmptyString': o = '%s = "" + %s;' % (R(a[0]), R(a[1]))
        elif n == 'ToPropertyKey': o = '%s = toPropertyKey(%s);' % (R(a[0]), R(a[1]))
        # environments
        elif n == 'GetParentEnvironment': o = '%s = envUp(cenv, %d);' % (R(a[0]), a[1])
        elif n == 'GetEnvironment': o = '%s = envUp(%s, %d);' % (R(a[0]), R(a[1]), a[2])
        elif n == 'GetClosureEnvironment': o = '%s = %s.__env;' % (R(a[0]), R(a[1]))
        elif n == 'CreateFunctionEnvironment': o = '%s = {p: cenv, s: []};' % R(a[0])
        elif n == 'CreateTopLevelEnvironment': o = '%s = {p: null, s: []};' % R(a[0])
        elif n == 'CreateEnvironment': o = '%s = {p: %s, s: []};' % (R(a[0]), R(a[1]))
        elif n in ('StoreToEnvironment', 'StoreToEnvironmentL', 'StoreNPToEnvironment', 'StoreNPToEnvironmentL'):
            o = '%s.s[%d] = %s;' % (R(a[0]), a[1], R(a[2]))
        elif n in ('LoadFromEnvironment', 'LoadFromEnvironmentL'):
            o = '%s = %s.s[%d];' % (R(a[0]), R(a[1]), a[2])
        # properties
        elif n in ('GetByIdShort', 'GetById', 'GetByIdLong'):
            o = '%s = getp(%s, S[%d]);' % (R(a[0]), R(a[1]), a[3])
        elif n in ('TryGetById', 'TryGetByIdLong'):
            o = '%s = tryGet(%s, S[%d]);' % (R(a[0]), R(a[1]), a[3])
        elif n == 'GetByIdWithReceiverLong':
            o = '%s = Reflect.get(Object(%s), S[%d], %s);' % (R(a[0]), R(a[1]), a[4], R(a[3]))
        elif n in ('PutByIdLoose', 'PutByIdLooseLong', 'TryPutByIdLoose', 'TryPutByIdLooseLong'):
            o = 'putLoose(%s, S[%d], %s);' % (R(a[0]), a[3], R(a[1]))
        elif n in ('PutByIdStrict', 'PutByIdStrictLong', 'TryPutByIdStrict', 'TryPutByIdStrictLong'):
            o = 'putStrict(%s, S[%d], %s);' % (R(a[0]), a[3], R(a[1]))
        elif n in ('DefineOwnById', 'DefineOwnByIdLong'):
            o = 'defOwn(%s, S[%d], %s, true);' % (R(a[0]), a[3], R(a[1]))
        elif n in ('DefineOwnByIndex', 'DefineOwnByIndexL', 'DefineOwnInDenseArray', 'DefineOwnInDenseArrayL'):
            o = 'defOwn(%s, %d, %s, true);' % (R(a[0]), a[2], R(a[1]))
        elif n == 'DefineOwnByVal':
            o = 'defOwn(%s, %s, %s, %s);' % (R(a[0]), R(a[2]), R(a[1]), 'true' if a[3] else 'false')
        elif n == 'DefineOwnGetterSetterByVal':
            o = 'defGS(%s, %s, %s, %s, %s);' % (R(a[0]), R(a[1]), R(a[2]), R(a[3]), 'true' if a[4] else 'false')
        elif n in ('PutOwnBySlotIdx', 'PutOwnBySlotIdxLong'):
            ks = lits.get(a[0])
            if ks is not None and a[2] < len(ks):
                o = 'defOwn(%s, %s, %s, true);' % (R(a[0]), key_js(ks[a[2]]), R(a[1]))
            else:
                o = 'putSlot(%s, %d, %s);' % (R(a[0]), a[2], R(a[1]))
        elif n == 'GetByVal': o = '%s = getp(%s, %s);' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'GetByIndex': o = '%s = getp(%s, %d);' % (R(a[0]), R(a[1]), a[2])
        elif n == 'PutByValLoose': o = 'putLoose(%s, %s, %s);' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'PutByValStrict': o = 'putStrict(%s, %s, %s);' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'DelByVal': o = '%s = delp(%s, %s, %d);' % (R(a[0]), R(a[1]), R(a[2]), a[3])
        elif n == 'CreatePrivateName': o = '%s = Symbol(S[%d]);' % (R(a[0]), a[1])
        elif n == 'AddOwnPrivateBySym': o = 'defOwn(%s, %s, %s, false);' % (R(a[0]), R(a[2]), R(a[1]))
        elif n == 'GetOwnPrivateBySym': o = '%s = privGet(%s, %s);' % (R(a[0]), R(a[1]), R(a[3]))
        elif n == 'PutOwnPrivateBySym': o = 'privPut(%s, %s, %s);' % (R(a[0]), R(a[3]), R(a[1]))
        elif n == 'PrivateIsIn': o = '%s = privHas(%s, %s);' % (R(a[0]), R(a[2]), R(a[1]))
        elif n == 'LoadParentNoTraps': o = '%s = Object.getPrototypeOf(%s);' % (R(a[0]), R(a[1]))
        elif n == 'GetPNameList':
            o = '%s = pnames(%s); %s = 0; %s = %s ? %s.length : 0;' % (R(a[0]), R(a[1]), R(a[2]), R(a[3]), R(a[0]), R(a[0]))
        elif n == 'GetNextPName':
            o = '%s = (%s < %s) ? %s[%s++] : undefined;' % (R(a[0]), R(a[3]), R(a[4]), R(a[1]), R(a[3]))
        # objects
        elif n in ('NewObjectWithBuffer', 'NewObjectWithBufferLong'):
            ks = shape_keys[a[1]]
            vs = slp(LV, a[2], len(ks))
            lits[a[0]] = ks
            o = '%s = mkObj([%s], [%s]);' % (R(a[0]), ','.join(key_js(k) for k in ks), ','.join(lit(v) for v in vs))
            lits_set = True
        elif n == 'NewObjectWithBufferAndParent':
            ks = shape_keys[a[2]]
            vs = slp(LV, a[3], len(ks))
            lits[a[0]] = ks
            o = '%s = mkObjP(%s, [%s], [%s]);' % (R(a[0]), R(a[1]), ','.join(key_js(k) for k in ks), ','.join(lit(v) for v in vs))
        elif n == 'NewObject': o = '%s = {};' % R(a[0])
        elif n == 'NewObjectWithParent': o = '%s = newObjP(%s);' % (R(a[0]), R(a[1]))
        elif n == 'NewArray': o = '%s = [];' % R(a[0])
        elif n in ('NewArrayWithBuffer', 'NewArrayWithBufferLong'):
            vs = slp(LV, a[3], a[2])
            o = '%s = [%s];' % (R(a[0]), ','.join(lit(v) for v in vs))
        elif n == 'CacheNewObject': o = ''
        elif n == 'CreateRegExp': o = '%s = new RegExp(S[%d], S[%d]);' % (R(a[0]), a[1], a[2])
        # closures
        elif n in ('CreateClosure', 'CreateClosureLongIndex'):
            o = '%s = mkClosure(%d, %s);' % (R(a[0]), a[2], R(a[1]))
        elif n in ('CreateGenerator', 'CreateGeneratorLongIndex'):
            o = '%s = mkGenerator(%d, %s);' % (R(a[0]), a[2], R(a[1]))
        elif n in ('CreateAsyncClosure', 'CreateAsyncClosureLongIndex'):
            o = '%s = mkClosure(%d, %s);' % (R(a[0]), a[2], R(a[1]))
        elif n in ('CreateBaseClass', 'CreateBaseClassLongIndex'):
            o = '[%s, %s] = mkClass(%d, %s, undefined, false);' % (R(a[0]), R(a[1]), a[3], R(a[2]))
        elif n in ('CreateDerivedClass', 'CreateDerivedClassLongIndex'):
            o = '[%s, %s] = mkClass(%d, %s, %s, true);' % (R(a[0]), R(a[1]), a[4], R(a[2]), R(a[3]))
        elif n == 'CreateThisForNew': o = '%s = createThis(%s);' % (R(a[0]), R(a[1]))
        elif n == 'CreateThisForSuper': o = '%s = createThisSuper(%s, %s);' % (R(a[0]), R(a[1]), R(a[2]))
        elif n == 'SelectObject': o = '%s = isObj(%s) ? %s : %s;' % (R(a[0]), R(a[2]), R(a[2]), R(a[1]))
        elif n == 'ThrowIfThisInitialized': o = 'if (%s !== EMPTY) throw new ReferenceError("this initialized");' % R(a[0])
        elif n == 'ThrowIfEmpty': o = 'if (%s === EMPTY) throw new ReferenceError("TDZ"); %s = %s;' % (R(a[1]), R(a[0]), R(a[1]))
        elif n == 'ThrowIfUndefined': o = 'if (%s === undefined) throw new ReferenceError("undef"); %s = %s;' % (R(a[1]), R(a[0]), R(a[1]))
        # calls
        elif n in ('Call1', 'Call2', 'Call3', 'Call4'):
            k = int(n[-1])
            o = '%s = call(%s, %s, [%s]);' % (R(a[0]), R(a[1]), R(a[2]), ','.join(R(x) for x in a[3:3 + k - 1]))
        elif n in ('Call', 'CallLong'):
            t, rest = outargs(a[2])
            o = '%s = call(%s, %s, [%s]);' % (R(a[0]), R(a[1]), R(t), ','.join(R(x) for x in rest))
        elif n in ('Construct', 'ConstructLong'):
            t, rest = outargs(a[2])
            o = '%s = construct(%s, %s, [%s], %s);' % (R(a[0]), R(a[1]), R(t), ','.join(R(x) for x in rest), R(a[1]))
        elif n == 'CallWithNewTarget':
            t, rest = outargs(a[3])
            o = '%s = construct(%s, %s, [%s], %s);' % (R(a[0]), R(a[1]), R(t), ','.join(R(x) for x in rest), R(a[2]))
        elif n == 'CallWithNewTargetLong':
            o = '%s = constructN(%s, r%d, %s, %s, %d);' % (R(a[0]), R(a[1]), fs - 8, R(a[2]), R(a[3]), fs)
        elif n == 'CallRequire':
            o = '%s = call(%s, undefined, [%d]);' % (R(a[0]), R(a[1]), a[2])
        elif n in ('CallBuiltin', 'CallBuiltinLong'):
            t, rest = outargs(a[2])
            b = bid(a[1])
            fn = BUILTIN_CALL.get(b)
            if b == 54:  # initRegexNamedGroups: the host RegExp has its groups
                o = '%s = undefined;' % R(a[0])
            elif b == -55:  # setFunctionName(fn, key, prefix): only the name
                o = 'try { Object.defineProperty(%s, "name", { value: (typeof %s === "symbol" ? "[" + (%s.description || "") + "]" : String(%s)), configurable: true }); } catch (e) {} %s = undefined;' % (R(rest[0]), R(rest[1]), R(rest[1]), R(rest[1]), R(a[0]))
            elif fn is None:
                o = 'throw new Error("unsupported builtin %d");' % a[1]
            else:
                o = '%s = %s(args, [%s]);' % (R(a[0]), fn, ','.join(R(x) for x in rest))
        elif n == 'GetBuiltinClosure':
            o = '%s = BUILTIN_CLOSURE(%d);' % (R(a[0]), bid(a[1]))
        elif n == 'DirectEval': o = '%s = (0, eval)(%s);' % (R(a[0]), R(a[1]))
        # arguments
        elif n in ('GetArgumentsPropByValLoose', 'GetArgumentsPropByValStrict'):
            o = '%s = (%s !== undefined ? %s : args)[%s];' % (R(a[0]), R(a[2]), R(a[2]), R(a[1]))
        elif n == 'GetArgumentsLength':
            o = '%s = (%s !== undefined ? %s : args).length;' % (R(a[0]), R(a[1]), R(a[1]))
        elif n in ('ReifyArgumentsStrict', 'ReifyArgumentsLoose'):
            o = 'if (%s === undefined) %s = mkArguments(args);' % (R(a[0]), R(a[0]))
        # iterators
        elif n == 'IteratorBegin':
            o = '[%s, %s] = iterBegin(%s);' % (R(a[0]), R(a[1]), R(a[1]))
        elif n == 'IteratorNext':
            o = '[%s, %s] = iterNext(%s, %s);' % (R(a[0]), R(a[1]), R(a[1]), R(a[2]))
        elif n == 'IteratorClose':
            o = 'iterClose(%s, %s);' % (R(a[0]), 'true' if a[1] else 'false')
        # control
        elif n == 'Ret': o = 'return %s;' % R(a[0])
        elif n == 'Throw': o = 'throw %s;' % R(a[0])
        elif n == 'Catch': o = '%s = EXC; EXC = undefined;' % R(a[0])
        elif n in ('Jmp', 'JmpLong'):
            o = jmp('true', a[0])
        elif n in ('JmpTrue', 'JmpTrueLong'): o = jmp(R(a[1]), a[0])
        elif n in ('JmpFalse', 'JmpFalseLong'): o = jmp('!' + R(a[1]), a[0])
        elif n in ('JmpUndefined', 'JmpUndefinedLong'): o = jmp('%s === undefined' % R(a[1]), a[0])
        elif n == 'JmpTypeOfIs': o = jmp('typeOfIs(%s, %d)' % (R(a[1]), a[2]), a[0])
        elif n in ('JmpBuiltinIs', 'JmpBuiltinIsLong'): o = jmp('isBuiltin(%s, %d)' % (R(a[2]), bid(a[1])), a[0])
        elif n in ('JmpBuiltinIsNot', 'JmpBuiltinIsNotLong'): o = jmp('!isBuiltin(%s, %d)' % (R(a[2]), bid(a[1])), a[0])
        elif n.startswith('J') and _jbase(n) in JCOND:
            b2 = _jbase(n)
            neg = b2.startswith('JNot')
            core = 'J' + b2[4:] if neg else b2
            opmap = {'JLess': '<', 'JLessEqual': '<=', 'JGreater': '>', 'JGreaterEqual': '>=',
                     'JEqual': '==', 'JStrictEqual': '==='}
            if b2 == 'JStrictNotEqual':
                cond = '%s !== %s' % (R(a[1]), R(a[2]))
            else:
                cond = '%s %s %s' % (R(a[1]), opmap[core], R(a[2]))
                if neg:
                    cond = '!(%s)' % cond
            o = jmp(cond, a[0])
        elif n == 'UIntSwitchImm':
            tbl = uint_switch(fid, p, a[1], a[3], a[4])
            for t in tbl: targets.add(t)
            targets.add(p + a[2])
            o = ('{ const v = %s; if (typeof v === "number" && v >= %d && v <= %d && v === (v >>> 0)) { ip = [%s][v - %d]; continue; } ip = %d; continue; }'
                 % (R(a[0]), a[3], a[4], ','.join(map(str, tbl)), a[3], p + a[2]))
        elif n == 'StringSwitchImm':
            tbl = string_switch(fid, p, a[2], a[4])
            for _, t in tbl: targets.add(t)
            targets.add(p + a[3])
            cases = ''.join('case S[%d]: ip = %d; continue;' % (sid, t) for sid, t in tbl)
            o = 'switch (%s) { %s default: ip = %d; continue; }' % (R(a[0]), cases, p + a[3])
        elif n in ('AsyncBreakCheck', 'ProfilePoint', 'Debugger', 'Unreachable'):
            o = ''
        else:
            o = 'throw new Error("unsupported opcode %s in fn %d");' % (n, fid)
        # track literal registers: any other write to a0 clears
        if n not in ('NewObjectWithBuffer', 'NewObjectWithBufferLong', 'NewObjectWithBufferAndParent',
                     'PutOwnBySlotIdx', 'PutOwnBySlotIdxLong'):
            if a[0] in lits and isinstance(a[0], int):
                # conservatively drop if instruction writes reg a[0]
                if n not in ('StoreToEnvironment', 'StoreNPToEnvironment', 'StoreToEnvironmentL', 'StoreNPToEnvironmentL',
                             'PutByIdStrict', 'PutByIdLoose', 'DefineOwnById', 'PutByValStrict', 'PutByValLoose',
                             'DefineOwnByVal', 'DefineOwnByIndex', 'DefineOwnInDenseArray', 'Ret', 'Throw',
                             'DefineOwnGetterSetterByVal') and not n.startswith('J'):
                    lits.pop(a[0], None)
        ops.append((p, o))

    lines = []
    has_h = bool(handlers)
    for p, o in ops:
        if p in targets:
            lines.append('case %d:' % p)
        if has_h:
            lines.append('pc=%d;' % p)
        lines.append(o)
    regs = ','.join('r%d' % i for i in range(fs + 1))
    hs = ','.join('[%d,%d,%d]' % (h.start, h.end, h.target) for h in handlers)
    if has_h:
        src = ('function(thisv,nt,args,cenv,self){var %s,ip=0,pc=0,EXC;const H=[%s];'
               'for(;;){try{switch(ip){%s}}catch(e){let f=false;for(const h of H){if(pc>=h[0]&&pc<h[1]){ip=h[2];EXC=e;f=true;break;}}if(!f)throw e;}}}'
               % (regs, hs, '\n'.join(lines)))
    else:
        src = ('function(thisv,nt,args,cenv,self){var %s,ip=0;'
               'for(;;){switch(ip){%s}}}' % (regs, '\n'.join(lines)))
    return src


if __name__ == '__main__':
    json.dump(S, open(os.path.join(OUT, 'strings.json'), 'w'))
    meta = []
    only = None
    if len(sys.argv) > 3:
        only = set(int(x) for x in sys.argv[3].split(','))
    # (newline='': the index counts bytes, so no CRLF on Windows)
    with open(os.path.join(OUT, 'fns.txt'), 'w', encoding='utf-8', newline='') as f:
        index = []
        pos = 0
        for fid in range(len(FH)):
            fh = FH[fid]
            meta.append([S[fh.functionName], fh.paramCount])
            if only is not None and fid not in only:
                index.append([0, 0])
                continue
            try:
                src = transpile(fid)
            except Exception as e:
                src = 'function(){throw new Error(%s)}' % json.dumps('transpile failed %d: %r' % (fid, e))
            b = src.encode('utf-8')
            f.write(src)
            index.append([pos, len(b)])
            pos += len(b)
            if fid % 5000 == 0:
                print('fid', fid, file=sys.stderr)
    json.dump({'meta': meta, 'index': index}, open(os.path.join(OUT, 'meta.json'), 'w'))
