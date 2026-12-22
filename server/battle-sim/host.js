'use strict';
// Boots the Just Loot client bundle (transpiled, see runtime.js) inside
// this process's global scope with stubbed React Native natives.
// MUST only be loaded inside the battle-sim worker process (worker.js):
// it installs browser-ish globals (window, navigator, HermesInternal...)
// that must never leak into the Express server's main thread.
const path = require('path');
const { createRuntime } = require('./runtime');

function deepStub(name) {
  const fn = function () { return deepStub(name + '()'); };
  return new Proxy(fn, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => '';
      if (k === Symbol.iterator) return undefined;
      if (k === 'then') return undefined;
      if (k === '__esModule') return true;
      if (k === 'toString' || k === 'valueOf') return () => '';
      if (k in t) return t[k];
      return deepStub(name + '.' + String(k));
    },
    apply() { return deepStub(name + '()'); },
    construct() { return deepStub('new ' + name); },
  });
}

function boot(opts = {}) {
  const G = globalThis;
  const log = opts.log || (() => {});
  // Hermes / RN native globals
  G.HermesInternal = {
    concat(...a) { return String(this) + a.join(''); },
    hasPromise: () => true,
    enablePromiseRejectionTracker: () => {},
    getEpochCounter: () => 0,
    useEngineQueue: () => false,
    getRuntimeProperties: () => ({ 'OSS Release Version': 'static_h' }),
    getFunctionLocation: () => ({}),
    setPromiseRejectionTrackingHook: () => {},
    hasES6Class: () => true,
  };
  G.nativePerformanceNow = () => performance.now();
  G.nativeModuleProxy = deepStub('nativeModuleProxy');
  G.__turboModuleProxy = function (name) { return deepStub('turbo:' + name); };
  G.nativeFabricUIManager = deepStub('fabric');
  G.__fbBatchedBridgeConfig = { remoteModuleConfig: [] };
  G.RN$Bridgeless = true;
  G.nativeCallSyncHook = () => null;
  G.nativeFlushQueueImmediate = () => {};
  G.expo = deepStub('expo');
  G.ExpoModulesCore_TurboModule = deepStub('ExpoTM');
  G.window = G;
  if (!G.navigator) G.navigator = { product: 'ReactNative' };

  const rt = createRuntime(path.join(__dirname, 'data'), { global: G });

  // trap __r during boot so the app entry isn't executed
  let realR;
  const deferred = [];
  Object.defineProperty(G, '__r', {
    configurable: true,
    get() {
      return function (id) { deferred.push(id); log('deferred __r(' + id + ')'); };
    },
    set(v) { realR = v; },
  });
  rt.runGlobal();
  Object.defineProperty(G, '__r', { configurable: true, writable: true, value: realR });
  // A module that fails to load (UI code needing natives) goes to the
  // RN global error handler, which throws it again later, past the
  // caller's try/catch, and ends the process. Requiring it just fails.
  if (G.ErrorUtils && G.ErrorUtils.setGlobalHandler) G.ErrorUtils.setGlobalHandler(() => {});
  return { rt, require: realR, deferred, G };
}

module.exports = { boot, deepStub };

