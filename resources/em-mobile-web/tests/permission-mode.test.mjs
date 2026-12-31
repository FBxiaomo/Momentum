import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readPermissionMode } from '../src/protocol/types.ts';

const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
    contents: `export { Composer } from './ui/components/Composer';
      export { useSessionActions } from './core/useSessionActions';`,
  },
  platform: 'node', packages: 'external', bundle: true, write: false, format: 'cjs', jsx: 'automatic',
});
const mod = { exports: {} };
runInNewContext(bundle.outputFiles[0].text, { module: mod, require: createRequire(import.meta.url) });
const { Composer, useSessionActions } = mod.exports;

test('权限菜单仅提供标准、自动、完全，旧只读会话不预选更高权限', () => {
  for (const [wire, label] of [['standard', '标准'], ['auto-review', '自动'], ['full', '完全'], ['readonly', '只读（旧配置）']]) {
    const html = renderToStaticMarkup(createElement(Composer, {
      permission: wire, draft: '', attachments: [], control: 'permission', contextWindow: null, contextPercent: null,
    }));
    assert.ok(html.includes(`选择权限，当前 ${label}`));
    const rows = [...html.matchAll(/class="md-menu-item composer-option" aria-pressed="(true|false)" aria-label="([^"]+)"/g)];
    assert.deepEqual(rows.map(row => row[2]), ['标准', '自动', '完全']);
    assert.deepEqual(rows.filter(row => row[1] === 'true').map(row => row[2]), wire === 'readonly' ? [] : [label]);
  }
});

test('旧权限别名保留只读，缺失或未知的设置事件不替换当前权限', () => {
  for (const value of ['readonly', 'restricted', 'sandbox']) assert.equal(readPermissionMode(value), 'readonly');
  for (const value of ['auto-review', 'auto_review']) assert.equal(readPermissionMode(value), 'auto-review');
  for (const value of [undefined, 'unknown', null]) assert.equal(readPermissionMode(value), undefined);
});

test('旧桌面的受限草稿在首次发送时保留只读权限', async () => {
  const current = { permission: 'standard' };
  const noop = () => {};
  let actions, sent;
  function Harness() {
    actions = useSessionActions({
      permission: current.permission, project: { id: 'p' }, session: null, draft: 'hello', attachments: [],
      fail: error => { throw error; },
      client: { async command(command, request) {
        if (command === 'session.create') return { permissionMode: 'restricted' };
        if (command === 'capability.models') return {};
        assert.equal(command, 'session.send');
        sent = request.data;
        return { sessionId: 's' };
      } },
      store: {
        navigation: { current: 0 }, activeTurn: { current: {} }, setBusy: noop, setMintStatus: noop,
        setComposerControl: noop, setChatOrigin: noop, setSession: noop, setModels: noop, setPage: noop,
        setDraft: noop, setAttachments: noop, setSessions: noop, migrateRuntime: noop,
        patchRuntime(id, patch) {
          Object.assign(current, typeof patch === 'function' ? patch(current) : patch);
        },
      },
    });
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  await actions.startNewSession();
  assert.equal(current.permission, 'readonly');
  renderToStaticMarkup(createElement(Harness));
  await actions.send();
  assert.equal(sent.permissionMode, 'readonly');
});

test('旧桌面端拒绝自动模式时保持只读，确认成功才更新会话权限', async () => {
  const current = { permission: 'readonly' };
  const failures = [];
  let accepted = false;
  let actions;
  function Harness() {
    actions = useSessionActions({
      permission: current.permission, session: { sessionId: 's' }, project: { id: 'p' },
      fail: error => failures.push(error.message),
      client: { async command(command, request) {
        assert.equal(command, 'session.setPermission');
        assert.equal(request.data.mode, 'auto-review');
        if (!accepted) throw Error('unsupported mode');
      } },
      store: { patchRuntime(id, patch) {
        assert.equal(id, 's');
        Object.assign(current, typeof patch === 'function' ? patch(current) : patch);
      } },
    });
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  await actions.setRemoteSetting('permission', 'auto-review');
  assert.deepEqual(failures, ['unsupported mode']);
  assert.equal(current.permission, 'readonly');
  accepted = true;
  await actions.setRemoteSetting('permission', 'auto-review');
  assert.equal(current.permission, 'auto-review');
});

test('调整思考强度只接受匹配的电脑回执，不覆盖更新的设置', async () => {
  const current = { thinking: 'medium' };
  const failures = [];
  let reply = { ok: true, level: 'low' };
  let actions;
  function Harness() {
    actions = useSessionActions({
      thinking: current.thinking, session: { sessionId: 's' }, project: { id: 'p' },
      fail: error => failures.push(error.message),
      client: { async command(command, request) {
        assert.equal(command, 'session.setThinking');
        assert.deepEqual({ ...request.data }, { level: 'high' });
        return reply;
      } },
      store: { patchRuntime(id, patch) {
        assert.equal(id, 's');
        Object.assign(current, typeof patch === 'function' ? patch(current) : patch);
      } },
    });
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  await actions.setRemoteSetting('thinking', 'high');
  assert.deepEqual(failures, ['电脑未确认思考强度，请重新检查']);
  assert.equal(current.thinking, 'medium');
  reply = { ok: true, level: 'high' };
  const write = actions.setRemoteSetting('thinking', 'high');
  assert.equal(current.thinking, 'medium');
  current.thinking = 'max';
  await write;
  assert.equal(current.thinking, 'max');
  renderToStaticMarkup(createElement(Harness));
  await actions.setRemoteSetting('thinking', 'high');
  assert.equal(current.thinking, 'high');
  assert.equal(failures.length, 1);
});

test('手机端共用桌面滑块，只展示可用档位与明确的提交操作', () => {
  const render = running => renderToStaticMarkup(createElement(Composer, {
    running, draft: '', attachments: [], control: 'thinking', thinking: 'high',
    thinkingOptions: ['low', 'high'], contextWindow: null, contextPercent: null,
  }));
  const menu = render(false);
  assert.match(menu, /role="slider"/);
  assert.match(menu, /aria-valuemax="1" aria-valuenow="1" aria-valuetext="高"/);
  assert.match(menu, />完成<\/button>/);
  assert.doesNotMatch(menu, />中<\/button>/);
  assert.doesNotMatch(render(true), /role="slider"/);
});
