'use strict';
// Child process hosting the game combat engine (forked by index.js).
// Isolated on purpose: booting the bundle installs browser-like globals
// (window, navigator, HermesInternal, ...) that must not leak into the
// Express server, and the process returns all its memory when it exits.
const send = (m) => { if (process.send) process.send(m); };
// The server went away (deploy, crash): don't linger as an orphan.
process.on('disconnect', () => process.exit(0));

let engine = null;
let bootError = null;
try {
  engine = require('./engine').createEngine();
} catch (e) {
  bootError = e;
}

process.on('message', (msg) => {
  const { id, method, payload } = msg;
  if (bootError) {
    send({ id, error: 'Battle simulator failed to start: ' + bootError.message });
    return;
  }
  try {
    if (!['fight', 'dpr', 'stats', 'power', 'depthEnemy', 'regionInfo', 'meta', 'calcs', 'dungeon', 'arenaTeamFight'].includes(method)) throw new Error('Unknown method ' + method);
    const result = engine[method](payload || {});
    send({ id, result });
  } catch (e) {
    send({ id, error: e && e.message ? e.message : String(e) });
  }
});

send({ ready: true, error: bootError ? bootError.message : null });
