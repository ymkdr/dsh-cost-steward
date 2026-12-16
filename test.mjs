import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from './index.js';

const dirs = [];
function setup(current, options = {}) {
  const dir = options.stateDir ?? mkdtempSync(join(tmpdir(), 'cost-steward-test-'));
  if (!options.stateDir) dirs.push(dir);
  const handlers = {}; const sections = []; const selects = []; let effort = current; let command;
  const ctx = { systemPrompt: { section: s => sections.push(s) }, on: (n,h) => { handlers[n] = h; }, inject: (names, cb) => { cb({ commands: { register: def => { command = def; return () => {}; } } }); } };
  apply(ctx, { stateDir: dir });
  const sessionId = options.sessionId ?? 'test-session';
  const provider = options.provider ?? 'deepseek-account'; const model = options.model ?? 'deepseek-flash';
  const agent = { session: { id: sessionId }, model: { current: () => ({ provider, model, reasoningEffort: effort }), select: s => { effort = s.reasoningEffort; selects.push(s); } } };
  let n = 0;
  const send = (text, blocks) => handlers['agent/inbox/inserted']({agent, message:{id:'m'+(++n), source:{kind:'user'}, content: blocks ?? [{type:'text',text}]}});
  return { sections, selects, send, dir, command, handlers, agent, setEffort: v => { effort = v; }, getEffort: () => effort, invoke: rawInput => command.handler({ agent, rawInput }) };
}

// 1. Auto effort: low by default, high for hard tasks, never off/max.
const t = setup('low');
t.send('翻译这段话');
assert.equal(t.selects.length, 0, 'low default is already active');
t.send('请严格证明这个定理');
assert.equal(t.selects.at(-1).reasoningEffort, 'high');
t.send('翻译这段话');
assert.equal(t.selects.at(-1).reasoningEffort, 'low', 'simple tasks now fall to low, not off');
t.send('还是不对，再检查一下');
assert.equal(t.selects.at(-1).reasoningEffort, 'high');
t.send('', [{type:'image'}]);
assert.equal(t.selects.at(-1).reasoningEffort, 'low');
assert.ok(!t.selects.some(s => s.reasoningEffort === 'off' || s.reasoningEffort === 'max'));
assert.ok(t.sections.some(s => s.order === 9500 && s.text.includes('普通文字问题')));

// 2. A manual UI selection locks the session; an explicit phrase unlocks it.
const m = setup('low');
m.send('翻译这段话'); // state now says the plugin chose low
m.setEffort('high'); // simulate user choosing high in the UI
m.send('今天天气怎么样');
assert.equal(m.selects.length, 0, 'the plugin must not overwrite the manual selection');
assert.equal(m.getEffort(), 'high');
m.send('请严格证明这个定理');
assert.equal(m.selects.length, 0, 'a locked session stays locked');
m.send('恢复自动选档');
assert.equal(m.selects.at(-1).reasoningEffort, 'low', 'unlock command restores auto');
m.send('请严格证明这个定理');
assert.equal(m.selects.at(-1).reasoningEffort, 'high');

// 3. An explicit non-default initial effort is treated as a manual lock.
const i = setup('high');
i.send('帮我写一份总结');
assert.equal(i.selects.length, 0);
i.send('请严格证明这个定理');
assert.equal(i.selects.length, 0);

// 4. Other providers are untouched.
const o = setup('low', { provider: 'other', model: 'x' });
o.send('请严格证明这个定理');
assert.equal(o.selects.length, 0);

// 5. State and audit files were actually written.
const st = JSON.parse(readFileSync(join(t.dir, 'state.json'), 'utf8'));
assert.equal(st.sessions['test-session'].lastAutoEffort, 'low');
const audit = readFileSync(join(t.dir, 'audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
assert.ok(audit.some(x => x.event === 'auto' && x.target === 'high'));
mkdirSync(join(t.dir, 'nested'), {recursive:true});

// 6. An omitted effort (DSH Auto) re-enables task-based selection.
const a = setup(undefined);
a.send('普通消息');
assert.equal(a.selects.at(-1).reasoningEffort, 'low');

// 7. Toggle off must lock the manual default even when it equals the last auto value.
const sw = setup('low');
sw.send('请严格证明这个定理');
assert.equal(sw.getEffort(), 'high');
assert.equal(sw.command.name, 'cost-steward');
assert.equal(sw.invoke('off').kind, 'success');
assert.equal(sw.getEffort(), 'low');
const beforeLockedSend = sw.selects.length;
sw.send('请严格证明这个定理');
assert.equal(sw.selects.length, beforeLockedSend, 'after toggle off the default is a manual lock');
assert.equal(sw.getEffort(), 'low');
assert.equal(sw.invoke('on').kind, 'success');
assert.equal(sw.getEffort(), undefined);
sw.send('请严格证明这个定理');
assert.equal(sw.getEffort(), 'high');

// 8. Runtime signals: two distinct failed tool calls escalate an auto session to high.
const rf = setup('low');
rf.send('继续做下一个 CU');
const fail = (c, id) => c.handlers['tools/result']({ agent: c.agent, rootCallId: id, callId: id, name: 'run_code' }, { isError: true });
fail(rf, 'call-1');
assert.equal(rf.getEffort(), 'low', 'one failed tool call is not enough');
fail(rf, 'call-1');
assert.equal(rf.getEffort(), 'low', 'the same root failure does not count twice');
fail(rf, 'call-2');
assert.equal(rf.getEffort(), 'high', 'two distinct failures escalate to high');
rf.send('继续下一步');
assert.equal(rf.getEffort(), 'low', 'the next user message resets to normal classification');

// 9. A long auto turn escalates after 16 steps; next user message resets.
const rs = setup('low');
rs.send('继续做');
const next = async () => ({ kind: 'enter', messages: [] });
await rs.handlers['agent/pre-step']({ agent: rs.agent, step: 15 }, next);
assert.equal(rs.getEffort(), 'low');
await rs.handlers['agent/pre-step']({ agent: rs.agent, step: 16 }, next);
assert.equal(rs.getEffort(), 'high');
rs.send('继续做');
assert.equal(rs.getEffort(), 'low');

// 10. The client module registers the Auto action in the official model-menu options slot.
const loaded = [];
globalThis.window = { __ModuleLoader__: { load(def) { loaded.push(def); } } };
await import('./client.js');
assert.equal(loaded.length, 1);
assert.equal(loaded[0].id, 'dsh-cost-steward');
const fakeReact = { createElement() {}, useState() {} };
const plugin = loaded[0].factory((name) => name === 'react' ? fakeReact : {});
assert.ok(plugin.inject.includes('remote.commands'), 'remote.commands must be declared for ctx.remote.commands');
let reg;
const dirStub = { store: { subscribe(fn) { return () => {}; }, getSnapshot() { return { current: null, pending: null }; } } };
plugin.apply({ slots: { inject(name, cb) { return cb(); }, register(opts, Component) { reg = { opts, Component }; return () => {}; } }, modelDirectories: { directoryFor() { return dirStub; } } });
assert.equal(reg.opts.name, 'conversation.input.model.options');
assert.equal(reg.opts.id, 'cost-steward-auto');
const face = reg.opts.inject('session-x');
assert.equal(face.directory, dirStub);
assert.equal(face.hooks.model, dirStub.store);
assert.equal(typeof face.execute, 'function');

for (const d of dirs) rmSync(d, {recursive:true, force:true});
console.log('cost-steward v0.4.0 tests passed');
