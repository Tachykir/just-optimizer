'use strict';
// A pool of optimizer workers (one game engine each) fed from one queue.
// A worker that dies (out of memory on a long run, a crash in the engine)
// is replaced and its job queued again once, so a search goes on instead
// of waiting forever for an answer that never comes.
// Engines of other computers (helpers, see server.js) join the pool as
// remote executors: a job given to one goes into that helper's outbox and
// comes back through remoteDone(). limit caps how many engines (local
// first, then remote) work at once; it can change while a search runs.
// Several searches share the pool: each job carries its search (owner),
// and setShare(owner, n) caps how many engines that search's jobs hold at
// once (view(owner) is the pool as that search sees it). A share can
// change while the search runs; jobs without an owner (rules, parsing,
// materialize) always go.
const path = require('path');
const os = require('os');
const { Worker } = require('worker_threads');

const DG_CHUNK = 2;
function mergeDungeon(rs) {
  const out = { n: 0, wins: 0, margin: 0, progress: 0, encountersCleared: 0, hpPct: 0, encWins: [], encounterCount: rs[0].encounterCount };
  for (const r of rs) {
    for (const k of ['n', 'wins', 'margin', 'progress', 'encountersCleared', 'hpPct']) out[k] += r[k] || 0;
    (r.encWins || []).forEach((e, i) => { out.encWins[i] = out.encWins[i] || { n: 0, wins: 0 }; out.encWins[i].n += e.n; out.encWins[i].wins += e.wins; });
  }
  return out;
}

class Pool {
  // workerData: passed to every worker (e.g. { fastLog: 'text' } for the
  // Dungeons pool, whose runs need the combat log).
  constructor(size, workerData) {
    this.workerData = workerData || null;
    this.size = Math.max(1, size || Math.max(1, os.cpus().length - 1));
    this.workers = [];
    this.queue = [];
    this.seq = 0;
    this.closing = false;
    this.limit = Infinity;
    this.remotes = new Map(); // helper id -> { executors: [{ jobs: [] }], send }
    this.shares = new Map(); // owner -> engines it may hold
    this.held = new Map(); // owner -> jobs of it out on an engine (local or remote)
  }
  // ---- searches sharing the pool ----
  setShare(owner, n) { this.shares.set(owner, Math.max(1, Math.floor(n) || 1)); this.pump(); }
  dropShare(owner) { this.shares.delete(owner); this.held.delete(owner); this.pump(); }
  heldBy(owner) { return this.held.get(owner) || 0; }
  canTake(job) { return !job.owner || !this.shares.has(job.owner) || this.heldBy(job.owner) < this.shares.get(job.owner); }
  take(job) { if (job.owner && !job.taken) { job.taken = true; this.held.set(job.owner, this.heldBy(job.owner) + 1); } }
  release(job) { if (job.taken) { job.taken = false; this.held.set(job.owner, Math.max(0, this.heldBy(job.owner) - 1)); } }
  // The first queued job an engine may take (localOnly: for a local one).
  nextJob(remote) {
    const i = this.queue.findIndex((j) => (!remote || !j.localOnly) && this.canTake(j));
    return i < 0 ? null : this.queue.splice(i, 1)[0];
  }
  // The pool as one search sees it: its jobs carry it, capacity is its share.
  view(owner) {
    return { run: (msg) => this.run(msg, undefined, owner), one: (msg) => this.one(msg), capacity: () => this.capacity(owner), owner };
  }
  // Engines that can work: the local ones and every helper's.
  remoteCount() { let n = 0; for (const h of this.remotes.values()) n += h.executors.length; return n; }
  capacity(owner) {
    const all = Math.max(1, Math.min(this.limit, this.workers.length + this.remoteCount()));
    return owner && this.shares.has(owner) ? Math.max(1, Math.min(all, this.shares.get(owner))) : all;
  }
  setLimit(n) { this.limit = n > 0 ? Math.floor(n) : Infinity; this.pump(); }
  // A helper's engines join: send(job) hands it a job ({ id, msg }),
  // cancel(job) takes back one answered here first.
  addRemote(id, engines, send, cancel) {
    this.removeRemote(id);
    this.remotes.set(id, { send, cancel, executors: Array.from({ length: Math.max(0, engines | 0) }, () => ({ jobs: [] })) });
    this.pump();
  }
  // A helper gone: its jobs go back to the front of the queue (they were
  // not the engines' fault, so this costs them no try).
  removeRemote(id) {
    const h = this.remotes.get(id);
    if (!h) return;
    this.remotes.delete(id);
    const back = [];
    h.executors.forEach((ex) => back.push(...ex.jobs));
    back.forEach((j) => this.release(j));
    if (back.length) this.queue.unshift(...back.sort((a, b) => a.id - b.id));
    this.pump();
  }
  remoteDone(id, jobId, result, error) {
    const h = this.remotes.get(id);
    if (!h) return false;
    for (const ex of h.executors) {
      const i = ex.jobs.findIndex((j) => j.id === jobId);
      if (i < 0) continue;
      const [job] = ex.jobs.splice(i, 1);
      if (error) job.reject(new Error(error)); else job.resolve(result);
      this.pump();
      return true;
    }
    return false;
  }
  // A remote job with no answer for ms (its message lost on the way, a
  // helper that hangs) goes back to the queue; a late answer is ignored.
  requeueStale(ms) {
    const now = Date.now(), back = [];
    for (const h of this.remotes.values()) for (const ex of h.executors) {
      ex.jobs = ex.jobs.filter((j) => { if (now - j.sentAt > ms) { back.push(j); return false; } return true; });
    }
    back.forEach((j) => this.release(j));
    if (back.length) { this.queue.unshift(...back.sort((a, b) => a.id - b.id)); this.pump(); }
    return back.length;
  }
  // Engines working right now (a remote one with a job queued counts).
  active() {
    let n = this.workers.filter((w) => w.busy && w.ready).length;
    for (const h of this.remotes.values()) n += h.executors.filter((ex) => ex.jobs.length).length;
    return n;
  }
  async start(onBoot) {
    const boots = [];
    for (let i = 0; i < this.size; i++) boots.push(this.spawn().then(() => { if (onBoot) onBoot(i + 1, this.size); }));
    await Promise.all(boots);
  }
  // One worker; resolves once its engine is up.
  spawn() {
    const w = new Worker(path.join(__dirname, 'worker.js'), { workerData: this.workerData, resourceLimits: { maxOldGenerationSizeMb: 512, stackSizeMb: 16 } });
    w.busy = true;
    w.job = null;
    this.workers.push(w);
    const ready = new Promise((resolve, reject) => {
      const onMsg = (m) => {
        if (m && m.ready) { w.off('message', onMsg); w.busy = false; w.ready = true; this.bootFails = 0; resolve(); this.pump(); }
      };
      w.on('message', onMsg);
      w.once('error', reject);
    });
    w.on('message', (m) => {
      if (!m || m.id === undefined || !w.job || w.job.id !== m.id) return;
      const job = w.job;
      w.job = null;
      w.busy = false;
      if (m.error) job.reject(new Error(m.error)); else job.resolve(m.result);
      this.pump();
    });
    w.on('error', (e) => console.error('[optimizer] worker error:', e.message));
    w.on('exit', (code) => {
      this.workers = this.workers.filter((x) => x !== w);
      if (this.closing) return;
      const job = w.job;
      w.job = null;
      if (job && !job.copy) {
        this.release(job);
        if ((job.tries || 0) < 1) { job.tries = (job.tries || 0) + 1; this.queue.unshift(job); }
        else job.reject(new Error('An engine stopped twice on the same job.'));
      }
      // An engine that dies before it is up dies the same way again: after
      // three such in a row no more are started (it used to loop for good)
      // and, with none left, the waiting jobs fail instead of waiting.
      if (!w.ready && (this.bootFails = (this.bootFails || 0) + 1) >= 3) {
        console.error(`[optimizer] an engine could not start (code ${code}), three times in a row - not starting more`);
        if (!this.workers.length) this.queue.splice(0).forEach((j) => j.reject(new Error('The game engines could not start.')));
        return;
      }
      console.error(`[optimizer] an engine stopped (code ${code}) - starting a new one`);
      this.spawn().catch((e) => console.error('[optimizer] could not start an engine:', e.message));
    });
    return ready;
  }
  // A Dungeons measurement (n runs of a party, ~0.5-1 s a run) is split
  // into jobs of DG_CHUNK runs on the same seeds (run i of a batch uses
  // seed0 + i * 104729, see engine dungeonBatch), so all the engines share
  // it instead of one engine running it while the rest wait; the parts are
  // added up (the worker's scores are sums over the runs).
  run(msg, tag, owner) {
    const cap = this.capacity(owner);
    if (msg && msg.op === 'dungeonRun' && msg.n > 1 && cap > 1) {
      // (one run a job when there are fewer runs than 2 per engine, so a
      // small measurement - a level probe of 8 runs - still fills them)
      const chunk = msg.n >= DG_CHUNK * cap ? DG_CHUNK : 1;
      const parts = [];
      for (let i = 0; i < msg.n; i += chunk) parts.push(this.run1(Object.assign({}, msg, { n: Math.min(chunk, msg.n - i), seed0: ((msg.seed0 || 0) + i * 104729) >>> 0 }), false, tag, owner));
      return Promise.all(parts).then(mergeDungeon);
    }
    return this.run1(msg, false, tag, owner);
  }
  run1(msg, localOnly, tag, owner) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      // (the engine it held goes back to its search however it ends)
      const job = { id, msg, localOnly: !!localOnly, tag, owner: owner || null };
      job.resolve = (r) => { this.release(job); resolve(r); };
      job.reject = (e) => { this.release(job); reject(e); };
      this.queue.push(job);
      this.pump();
    });
  }
  // Local engines first, then the helpers' (each takes a second job ahead,
  // so the trip over the internet doesn't leave it idle), never more
  // engines working than the limit.
  pump() {
    if (!this.queue.length) return this.steal();
    let active = this.active();
    for (const w of this.workers) {
      if (!this.queue.length || active >= this.limit) break;
      if (w.busy || !w.ready) continue;
      const job = this.nextJob(false);
      if (!job) break;
      this.take(job);
      w.busy = true;
      w.job = job;
      active++;
      w.postMessage(Object.assign({ id: job.id }, job.msg));
    }
    const give = (h, ex) => { const job = this.nextJob(true); if (!job) return false; this.take(job); job.sentAt = Date.now(); ex.jobs.push(job); h.send(job); return true; };
    for (const h of this.remotes.values()) for (const ex of h.executors) {
      if (active >= this.limit) break;
      if (ex.jobs.length) continue;
      if (!give(h, ex)) break;
      active++;
    }
    for (const h of this.remotes.values()) for (const ex of h.executors) {
      if (ex.jobs.length !== 1) continue;
      if (!give(h, ex)) break;
    }
    this.steal();
  }
  // The end of a round: the queue is empty, a local engine is idle and a
  // helper still holds jobs (its second, prefetched one waits behind the
  // first). The idle engine runs a copy - the first answer wins, so the
  // round doesn't wait on the slowest machine.
  steal() {
    if (!this.remotes.size || this.queue.some((j) => this.canTake(j))) return;
    let active = this.active();
    for (const w of this.workers) {
      if (active >= this.limit) break;
      if (w.busy || !w.ready) continue;
      let pick = null;
      for (const h of this.remotes.values()) for (const ex of h.executors) {
        ex.jobs.forEach((j, i) => { if (!j.copied && (!pick || i > pick.i || (i === pick.i && j.sentAt < pick.j.sentAt))) pick = { j, i }; });
      }
      if (!pick) return;
      const job = pick.j;
      job.copied = true;
      w.busy = true;
      w.job = { id: job.id, msg: job.msg, copy: true, resolve: (r) => { this.dropRemoteJob(job.id); job.resolve(r); }, reject: (e) => { this.dropRemoteJob(job.id); job.reject(e); } };
      active++;
      w.postMessage(Object.assign({ id: job.id }, job.msg));
    }
  }
  // A job answered here: the helper's copy no longer holds its executor
  // (its late answer is ignored).
  dropRemoteJob(jobId) {
    for (const h of this.remotes.values()) for (const ex of h.executors) {
      const i = ex.jobs.findIndex((j) => j.id === jobId);
      if (i >= 0) { const [j] = ex.jobs.splice(i, 1); if (h.cancel) h.cancel(j); return; }
    }
  }
  // Jobs of one tag not started yet are dropped (a helper told that the
  // main computer has the answer already); their promises reject with
  // .cancelled set.
  cancel(tag) {
    const out = this.queue.filter((j) => j.tag === tag);
    if (!out.length) return 0;
    this.queue = this.queue.filter((j) => j.tag !== tag);
    out.forEach((j) => { const e = new Error('cancelled'); e.cancelled = true; j.reject(e); });
    return out.length;
  }
  // Ask one worker (rules, materialize) - a local one: these are quick and
  // the search waits for them.
  one(msg) { return this.run1(msg, true); }
  async close() { this.closing = true; await Promise.all(this.workers.map((w) => w.terminate())); }
}
module.exports = { Pool };
