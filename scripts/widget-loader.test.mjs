import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const source = await readFile(new URL('../apps/web/public/widget/reporty.js', import.meta.url), 'utf8');
const panelSource = stripTypeScriptTypes(await readFile(new URL('../apps/extension/lib/review-panel.ts', import.meta.url), 'utf8'))
  .replace(/^export /gm, '');

for (const first of ['widget', 'extension']) test(`a connected extension takes priority only for the matching widget environment (${first} first)`, () => {
  const widget = { dataset: {} }, overlay = { dataset: { active: 'false' } };
  const document = new EventTarget();
  document.getElementById = id => ({ 'reporty-widget': widget, 'reporty-overlay': overlay })[id];
  // The host page and isolated content script share the DOM, not their JS state.
  const load = () => vm.runInNewContext(panelSource + '\n({ activateExtensionPanel, watchWidget, publishWidget, watchExtension, extensionPanelActive })', { document, Event });
  const script = load(), content = load();
  let connection;
  let hidden = script.extensionPanelActive();
  const unsubscribe = script.watchExtension(() => { hidden = script.extensionPanelActive(); });
  const connect = id => { connection = id; return content.activateExtensionPanel(overlay, id); };
  const stop = content.watchWidget(() => connect(connection));
  assert.equal(hidden, false);
  if (first === 'widget') script.publishWidget(widget, 'site');
  assert.equal(connect('site'), true);
  if (first === 'extension') script.publishWidget(widget, 'site');
  assert.equal(hidden, true);
  assert.deepEqual(overlay.dataset, {active:'true'});
  assert.equal(connect('other'), false);
  assert.equal(hidden, false);
  script.publishWidget(widget, 'other');
  assert.equal(hidden, true);
  assert.equal(connect(undefined), false);
  assert.equal(hidden, false);
  script.publishWidget(widget, undefined);
  assert.equal(connect('site'), true);
  script.publishWidget(widget, 'other');
  assert.equal(hidden, false);
  stop();
  unsubscribe();
});

test('loader downloads the panel only after enabling its environment', async () => {
  let enabled = false;
  let poll;
  const appended = [];
  const requests = [];
  vm.runInNewContext(source, {
    document: {
      visibilityState: 'visible', hasFocus: () => true, addEventListener() {},
      currentScript: { dataset: { reporty: 'environment-key' }, src: 'https://reporty.example/widget/reporty.js' },
      createElement: () => ({ dataset: {} }),
      head: { append: script => appended.push(script) },
    },
    window: { opener: null, addEventListener() {} },
    URL, encodeURIComponent,
    fetch: async (url, options) => { requests.push({url, options}); return {ok: true, json: async () => ({enabled})}; },
    setInterval: callback => { poll = callback; },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(appended.length, 0);
  enabled = true;
  await poll();
  assert.equal(appended.length, 1);
  assert.equal(appended[0].src, 'https://reporty.example/widget/panel.js');
  assert.equal(appended[0].dataset.reporty, 'environment-key');
  assert.equal(requests[0].options.credentials, 'omit');
  await poll();
  assert.equal(appended.length, 1);
  appended[0].onerror();
  await poll();
  assert.equal(appended.length, 2);
});

test('installation handshake works while disabled and replies only to the dashboard opener', async () => {
  let receive;
  const replies = [];
  const opener = { postMessage: (data, origin) => replies.push({ data, origin }) };
  const nonce = '12345678-1234-1234-1234-123456789abc';
  vm.runInNewContext(source, {
    document: { visibilityState: 'visible', hasFocus: () => true, addEventListener() {}, currentScript: { dataset: { reporty: 'environment-key' }, src: 'https://reporty.example/widget/reporty.js' } },
    window: { opener, addEventListener: (name, callback) => { if (name === 'message') receive = callback; } },
    URL, encodeURIComponent,
    fetch: async () => ({ ok: true, json: async () => ({ enabled: false }) }),
    setInterval() {},
  });
  const request = { origin: 'https://reporty.example', source: opener, data: { type: 'REPORTY_VERIFY_WIDGET', nonce } };
  for (const change of [
    { origin: 'https://foreign.example' }, { source: { postMessage() {} } },
    { data: { type: 'REPORTY_VERIFY_WIDGET', nonce: 'invalid' } },
    { data: { type: 'OTHER', nonce } }, { data: null },
  ]) receive({ ...request, ...change });
  assert.equal(replies.length, 0);
  receive(request);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].origin, 'https://reporty.example');
  assert.equal(replies[0].data.type, 'REPORTY_WIDGET_VERIFIED');
  assert.equal(replies[0].data.nonce, nonce);
  assert.equal(replies[0].data.key, 'environment-key');
  assert.deepEqual(Object.keys(replies[0].data).sort(), ['key', 'nonce', 'type']);
});

test('loader skips configuration calls without focus and resumes when the page returns', async () => {
  let focused = false, poll, calls = 0;
  const listeners = {};
  const document = {
    visibilityState: 'visible', hasFocus: () => focused,
    currentScript: { dataset: { reporty: 'environment-key' }, src: 'https://reporty.example/widget/reporty.js' },
    addEventListener: (name, callback) => { listeners[name] = callback; },
  };
  vm.runInNewContext(source, {
    document, window: { addEventListener: (name, callback) => { listeners[name] = callback; } }, URL, encodeURIComponent,
    fetch: async () => { calls++; return { ok: true, json: async () => ({ enabled: false }) }; },
    setInterval: callback => { poll = callback; },
  });
  await poll(); assert.equal(calls, 0);
  focused = true; await listeners.focus(); assert.equal(calls, 1);
  document.visibilityState = 'hidden'; await poll(); assert.equal(calls, 1);
  document.visibilityState = 'visible'; await listeners.visibilitychange(); assert.equal(calls, 2);
  focused = false; await poll(); assert.equal(calls, 2);
});

test('loader starts an unfocused playground iframe from the trusted dashboard and pauses inactive frames', async () => {
  let receive, poll, now = 0, calls = 0, enabled = false;
  const appended = [];
  const listeners = {};
  const parent = {};
  const document = {
    visibilityState: 'visible', hasFocus: () => false, addEventListener: (name, callback) => { listeners[name] = callback; },
    currentScript: { dataset: { reporty: 'environment-key' }, src: 'https://reporty.example/widget/reporty.js' },
    createElement: () => ({ dataset: {} }), head: { append: script => appended.push(script) },
  };
  vm.runInNewContext(source, {
    document, window: { parent, addEventListener: (name, callback) => { if (name === 'message') receive = callback; } }, URL, encodeURIComponent, Date: { now: () => now },
    fetch: async () => { calls++; return { ok: true, json: async () => ({ enabled }) }; },
    setInterval: callback => { poll = callback; },
  });
  const connect = { source: parent, origin: 'https://reporty.example', data: { type: 'REPORTY_PLAYGROUND_CONNECT', key: 'environment-key', nonce: '12345678-1234-1234-1234-123456789abc', active: true } };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  for (const patch of [{ source: {} }, { origin: 'https://evil.example' }, { data: { ...connect.data, key: 'other' } }, { data: { ...connect.data, nonce: 'invalid' } }]) receive({ ...connect, ...patch });
  await flush(); assert.equal(calls, 0);
  receive(connect); await flush(); assert.equal(calls, 1);
  receive(connect); await flush(); assert.equal(calls, 1, 'heartbeats do not increase API polling frequency');
  receive({ ...connect, data: { ...connect.data, active: false } }); await flush(); await poll();
  assert.equal(calls, 1);
  receive(connect); await flush(); assert.equal(calls, 2);
  now = 3001; await poll(); assert.equal(calls, 2);
  enabled = true;
  document.visibilityState = 'hidden'; receive(connect); await flush(); assert.equal(calls, 2);
  document.visibilityState = 'visible'; await listeners.visibilitychange(); await flush();
  assert.equal(calls, 3);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].src, 'https://reporty.example/widget/panel.js');
});
