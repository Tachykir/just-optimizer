'use strict';
// Client for the battle-sim worker (worker.js). One worker, requests are
// queued in order; the worker is restarted if it crashes or a request
// times out.
//
// The worker is a child PROCESS, not a worker thread: a thread's memory
// stays with the server process after the thread ends, a process gives
// all of it back to the OS when it exits - so the ~200 MB bundle costs
// nothing while nobody is fighting.
const path = require('path');
const { fork } = require('child_process');

const TIMEOUT_MS = 60000;
// The worker holds the game bundle (~190 MB resident), and Railway bills
// memory by the second whether or not anyone is fighting. It is shut down
// after this long without a request and started again on the next one,
// which costs about a second on that first call. One minute: most
// sessions run their fights in a burst.
const IDLE_SHUTDOWN_MS = Number(process.env.BATTLE_SIM_IDLE_MS || 60 * 1000);
let idleTimer = null;
let worker = null;
let seq = 0;
const pending = new Map();
let readyPromise = null;

function start() {
  // A 320 MB heap fits the bundle plus a fight; the larger stack is for
  // the translated game code's deep call chains (kept under the usual
  // 8 MB OS stack).
  const child = fork(path.join(__dirname, 'worker.js'), [], {
    execArgv: ['--max-old-space-size=320', '--stack-size=7000'],
    serialization: 'advanced',
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  worker = child;
  readyPromise = new Promise((resolve) => {
    const onMsg = (m) => {
      if (m && m.ready) { child.off('message', onMsg); resolve(m.error || null); }
    };
    child.on('message', onMsg);
    child.once('exit', () => resolve('worker exited while starting'));
  });
  child.on('message', (m) => {
    if (!m || m.id === undefined) return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) p.reject(new Error(m.error));
    else p.resolve(m.result);
  });
  const fail = (err) => {
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(err); }
    pending.clear();
    if (worker === child) worker = null;
  };
  child.on('error', fail);
  child.on('exit', (code, signal) => {
    if (code !== 0 && pending.size) fail(new Error('Battle simulator worker exited (' + (signal || code) + ').'));
    if (worker === child) worker = null;
  });
}

function scheduleIdleShutdown() {
  if (idleTimer) clearTimeout(idleTimer);
  if (!IDLE_SHUTDOWN_MS) return;
  idleTimer = setTimeout(() => {
    if (!worker || pending.size) return;
    const w = worker;
    worker = null;
    readyPromise = null;
    w.kill();
  }, IDLE_SHUTDOWN_MS);
  // A pending shutdown must not keep the process alive on its own.
  if (idleTimer.unref) idleTimer.unref();
}

async function call(method, payload) {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (!worker) start();
  const bootErr = await readyPromise;
  if (bootErr) throw new Error('Battle simulator failed to start: ' + bootErr);
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Battle simulation timed out.'));
      if (worker) { worker.kill(); worker = null; }
    }, TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    worker.send({ id, method, payload });
  }).finally(() => {
    if (!pending.size) scheduleIdleShutdown();
  });
}

// Warming up at boot meant every deploy paid for the bundle even if
// nobody opened Battle Simulations, so this is off unless
// BATTLE_SIM_WARMUP=1 is set.
function warmup() {
  if (process.env.BATTLE_SIM_WARMUP !== '1') return;
  call('meta', {}).catch((e) => console.error('[battle-sim] warmup failed:', e.message));
}

// Resident memory of the engine process in MB (Linux /proc), null when
// it is not running or the number can't be read.
function memoryMb() {
  if (!worker || !worker.pid) return null;
  try {
    const m = /VmRSS:\s+(\d+)\s+kB/.exec(require('fs').readFileSync(`/proc/${worker.pid}/status`, 'utf8'));
    return m ? Math.round(Number(m[1]) / 1024) : null;
  } catch (e) { return null; }
}

module.exports = { call, warmup, isRunning: () => !!worker, memoryMb };
