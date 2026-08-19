import assert from 'node:assert/strict';
import {
  buildAccessBlockers,
  confirmServicePortOwner,
  parseLsofListenerOutput,
  verificationScopeLines
} from './devtools-smoke-access-core.mjs';

const devtoolsListeners = parseLsofListenerOutput([
  'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME',
  'wechatwebdevtools 123 user 8u IPv4 0x0 0t0 TCP 127.0.0.1:52883 (LISTEN)'
].join('\n'));
const otherListeners = parseLsofListenerOutput([
  'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME',
  'node 456 user 8u IPv4 0x0 0t0 TCP 127.0.0.1:52883 (LISTEN)'
].join('\n'));

assert.deepEqual(devtoolsListeners, {
  listenerCount: 1,
  devtoolsLikeListenerCount: 1
});
assert.deepEqual(otherListeners, {
  listenerCount: 1,
  devtoolsLikeListenerCount: 0
});
assert.deepEqual(parseLsofListenerOutput(''), {
  listenerCount: 0,
  devtoolsLikeListenerCount: 0
});

const base = {
  project: { ok: true },
  cli: { ok: true },
  port: { ok: true }
};
const ownerFromDevToolsListener = confirmServicePortOwner({
  lsof: { available: true, ...devtoolsListeners, detail: 'one DevTools listener' },
  idePort: { devtoolsLikeCount: 0 }
});
assert.equal(ownerFromDevToolsListener.ok, true);
assert.deepEqual(buildAccessBlockers({ ...base, owner: ownerFromDevToolsListener }), []);

const ownerFromOtherListener = confirmServicePortOwner({
  lsof: { available: true, ...otherListeners, detail: 'one non-DevTools listener' },
  idePort: { devtoolsLikeCount: 1 }
});
assert.equal(ownerFromOtherListener.ok, false);
assert.match(buildAccessBlockers({ ...base, owner: ownerFromOtherListener }).join('\n'), /not confirmed/);

const ownerFromProcessFallback = confirmServicePortOwner({
  lsof: { available: false, listenerCount: 0, devtoolsLikeListenerCount: 0, detail: 'unavailable' },
  idePort: { devtoolsLikeCount: 1 }
});
assert.equal(ownerFromProcessFallback.ok, true);
assert.deepEqual(buildAccessBlockers({ ...base, owner: ownerFromProcessFallback }), []);

const unconfirmedFallback = confirmServicePortOwner({
  lsof: { available: false, listenerCount: 0, devtoolsLikeListenerCount: 0, detail: 'unavailable' },
  idePort: { devtoolsLikeCount: 0 }
});
assert.equal(unconfirmedFallback.ok, false);
assert.match(buildAccessBlockers({ ...base, owner: unconfirmedFallback }).join('\n'), /not confirmed/);
assert.match(buildAccessBlockers({
  ...base,
  cli: { ok: false },
  owner: ownerFromDevToolsListener
}).join('\n'), /CLI is unavailable/);
assert.match(buildAccessBlockers({
  ...base,
  port: { ok: false },
  owner: ownerFromDevToolsListener
}).join('\n'), /port is not listening/);
assert.equal(verificationScopeLines.some((line) => /UI journey.*unverified/.test(line)), true);
assert.equal(verificationScopeLines.some((line) => /real-device journey: unverified/.test(line)), true);

console.log('DevTools smoke access behavior checks passed.');
