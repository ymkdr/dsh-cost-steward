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
  let guard = null; const injected = [];
  const ctx = { systemPrompt: { section: s => sections.push(s) }, on: (n,h) => { handlers[n] = h; }, inject: (names, cb) => { cb({ commands: { register: def => { command = def; return () => {}; } }, tools: { guard: fn => { guard = fn; return () => {}; } }, effect: fn => fn() }); } };
  let llmCalls = 0;
  ctx.llm = { async resolveModelInfo(provider, model) {
    llmCalls++;
    const ids = options.levels ?? (provider === 'deepseek-account' ? ['low', 'high'] : []);
    return { provider, id: model, reasoning: { efforts: ids.map(id => ({ id })) } };
  } };
  apply(ctx, { ...(options.config ?? {}), stateDir: dir });
  const sessionId = options.sessionId ?? 'test-session';
  const provider = options.provider ?? 'deepseek-account'; const model = options.model ?? 'deepseek-flash';
  const agent = { session: { id: sessionId }, model: { current: () => ({ provider, model, reasoningEffort: effort }), select: s => { effort = s.reasoningEffort; selects.push(s); } }, inject: m => { injected.push(m); } };
  let n = 0;
  const send = (text, blocks) => handlers['agent/inbox/inserted']({agent, message:{id:'m'+(++n), source:{kind:'user'}, content: blocks ?? [{type:'text',text}]}});
  return { sections, selects, send, dir, command, handlers, agent, injected, guard: () => guard, getLlmCalls: () => llmCalls, setEffort: v => { effort = v; }, getEffort: () => effort, invoke: rawInput => command.handler({ agent, rawInput }) };
}

// 1. Auto effort: low by default, high for hard tasks, never off/max.
const t = setup('low');
await t.send('翻译这段话');
assert.equal(t.selects.length, 0, 'low default is already active');
await t.send('请严格证明这个定理');
assert.equal(t.selects.at(-1).reasoningEffort, 'high');
await t.send('翻译这段话');
assert.equal(t.selects.at(-1).reasoningEffort, 'low', 'simple tasks now fall to low, not off');
await t.send('还是不对，再检查一下');
assert.equal(t.selects.at(-1).reasoningEffort, 'high');
await t.send('', [{type:'image'}]);
assert.equal(t.selects.at(-1).reasoningEffort, 'low');
assert.ok(!t.selects.some(s => s.reasoningEffort === 'off' || s.reasoningEffort === 'max'));
assert.ok(t.sections.some(s => s.order === 9500 && s.text.includes('普通文字问题')));

// 2. A manual UI selection locks the session; an explicit phrase unlocks it.
const m = setup('low');
await m.send('翻译这段话'); // state now says the plugin chose low
m.setEffort('high'); // simulate user choosing high in the UI
await m.send('今天天气怎么样');
assert.equal(m.selects.length, 0, 'the plugin must not overwrite the manual selection');
assert.equal(m.getEffort(), 'high');
await m.send('请严格证明这个定理');
assert.equal(m.selects.length, 0, 'a locked session stays locked');
await m.send('恢复自动选档');
assert.equal(m.selects.at(-1).reasoningEffort, 'low', 'unlock command restores auto');
await m.send('请严格证明这个定理');
assert.equal(m.selects.at(-1).reasoningEffort, 'high');

// 3. An explicit non-default initial effort is treated as a manual lock.
const i = setup('high');
await i.send('帮我写一份总结');
assert.equal(i.selects.length, 0);
await i.send('请严格证明这个定理');
assert.equal(i.selects.length, 0);

// 4. Other providers are untouched.
const o = setup('low', { provider: 'other', model: 'x' });
await o.send('请严格证明这个定理');
assert.equal(o.selects.length, 0);

// 5. State and audit files were actually written.
const st = JSON.parse(readFileSync(join(t.dir, 'state.json'), 'utf8'));
assert.equal(st.sessions['test-session'].lastAutoEffort, 'low');
const audit = readFileSync(join(t.dir, 'audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
assert.ok(audit.some(x => x.event === 'auto' && x.target === 'high'));
mkdirSync(join(t.dir, 'nested'), {recursive:true});

// 6. An omitted effort (DSH Auto) re-enables task-based selection.
const a = setup(undefined);
await a.send('普通消息');
assert.equal(a.selects.at(-1).reasoningEffort, 'low');

// 7. Toggle off must lock the manual default even when it equals the last auto value.
const sw = setup('low');
await sw.send('请严格证明这个定理');
assert.equal(sw.getEffort(), 'high');
assert.equal(sw.command.name, 'cost-steward');
assert.equal((await sw.invoke('off')).kind, 'success');
assert.equal(sw.getEffort(), 'low');
const beforeLockedSend = sw.selects.length;
await sw.send('请严格证明这个定理');
assert.equal(sw.selects.length, beforeLockedSend, 'after toggle off the default is a manual lock');
assert.equal(sw.getEffort(), 'low');
assert.equal((await sw.invoke('on')).kind, 'success');
assert.equal(sw.getEffort(), undefined);
await sw.send('请严格证明这个定理');
assert.equal(sw.getEffort(), 'high');

// 8. Runtime signals: two distinct failed tool calls escalate an auto session to high.
const rf = setup('low');
await rf.send('继续做下一个 CU');
const fail = (c, id) => c.handlers['tools/result']({ agent: c.agent, rootCallId: id, callId: id, name: 'run_code' }, { isError: true });
fail(rf, 'call-1');
assert.equal(rf.getEffort(), 'low', 'one failed tool call is not enough');
fail(rf, 'call-1');
assert.equal(rf.getEffort(), 'low', 'the same root failure does not count twice');
fail(rf, 'call-2');
assert.equal(rf.getEffort(), 'high', 'two distinct failures escalate to high');
await rf.send('继续下一步');
assert.equal(rf.getEffort(), 'low', 'the next user message resets to normal classification');

// 9. A long auto turn escalates after 16 steps; next user message resets.
const rs = setup('low');
await rs.send('继续做');
const next = async () => ({ kind: 'enter', messages: [] });
await rs.handlers['agent/pre-step']({ agent: rs.agent, step: 15 }, next);
assert.equal(rs.getEffort(), 'low');
await rs.handlers['agent/pre-step']({ agent: rs.agent, step: 16 }, next);
assert.equal(rs.getEffort(), 'high');
await rs.send('继续做');
assert.equal(rs.getEffort(), 'low');

// 10. The client module registers the Auto action in the official model-menu options slot.
const loaded = [];
globalThis.window = { __ModuleLoader__: { load(def) { loaded.push(def); } } };
await import('./client.js');
assert.equal(loaded.length, 1);
assert.equal(loaded[0].id, 'dsh-cost-steward');
const fakeReact = { createElement() {}, useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}]; }, useCallback(fn) { return fn; }, useSyncExternalStore(_subscribe, read) { return read(); }, useEffect() {} };
const plugin = loaded[0].factory((name) => name === 'react' ? fakeReact : {});
assert.ok(plugin.inject.includes('remote:commands'), '0.4 associated remote command key must be declared');
assert.ok(!plugin.inject.includes('remote.commands'), 'do not rely on the legacy dotted associated key');
let reg;
let commandCall;
const dirStub = { store: { subscribe(fn) { return () => {}; }, getSnapshot() { return { current: null, pending: null }; } } };
plugin.apply({
  slots: { inject(name, cb) { return cb(); }, register(opts, Component) { reg = { opts, Component }; return () => {}; } },
  modelDirectories: { directoryFor() { return dirStub; } },
  remote: { commands: { async execute(...args) { commandCall = args; return { ok: true, value: { result: { kind: 'success', text: 'ok' } } }; } } },
});
assert.equal(reg.opts.name, 'conversation.input.model.options');
assert.equal(reg.opts.id, 'cost-steward-auto');
const face = reg.opts.inject('session-x');
assert.equal(face.sessionId, 'session-x');
assert.equal(face.directory, dirStub);
assert.equal(face.hooks, undefined, 'the removed hooks.model handoff is not used on 0.4');
assert.equal(typeof face.execute, 'function');
await face.execute('/cost-steward on');
assert.deepEqual(commandCall, ['session-x', '/cost-steward on', []]);
assert.equal(typeof reg.Component, 'function');
assert.doesNotThrow(() => reg.Component({ locked: false, reportFailure() {}, directory: dirStub, sessionId: 'session-x', execute: face.execute }), 'component renders with the 0.4 slot props without useModel/directory.execution');
const clientSource = readFileSync(new URL('./client.js', import.meta.url), 'utf8');
assert.ok(!/\buseModel\s*\(/.test(clientSource), 'DSH 0.4 no longer supplies a callable useModel to this slot');

// Once the route capability is cached, the effort must change before the next step captures it.
const warm = setup('low');
await new Promise(resolve => setImmediate(resolve));
const selecting = warm.send('请严格证明这个定理');
assert.equal(warm.getEffort(), 'high', 'cached classification selects synchronously before step capture');
await selecting;

// Dynamic catalogs: no real network, credentials or paid completions.
const four = ['low', 'medium', 'high', 'xhigh'];
for (const provider of ['relay-a', 'relay-b']) {
  const r = setup(undefined, { provider, levels: four });
  for (const [text, expected] of [['你好', 'low'], ['整理文档', 'medium'], ['排查根因', 'high'], ['架构设计', 'high']]) {
    await r.send(text);
    assert.equal(r.getEffort(), expected);
    assert.equal(r.selects.at(-1).provider, provider);
  }
  await r.handlers['agent/pre-step']({ agent: r.agent, step: 18 }, next);
  assert.equal(r.getEffort(), 'high', 'long turns cannot downgrade; default cap is high');
  await r.send('你好');
  for (let i = 0; i < 4; i++) fail(r, 'failure-' + i);
  assert.equal(r.getEffort(), 'high', 'default maxAutoEffort caps auto escalation at high');
  r.setEffort('medium');
  await r.handlers['agent/pre-step']({ agent: r.agent, step: 20 }, next);
  await r.send('疑难 bug');
  assert.equal(r.getEffort(), 'medium', 'manual selection wins');
  await r.invoke('on');
  await r.send('架构设计');
  assert.equal(r.getEffort(), 'high', 'default cap also limits keyword classification');
  await r.invoke('off');
  await r.send('排查根因');
  assert.equal(r.getEffort(), 'low');
}
const opt = setup(undefined, { provider: 'relay-x', levels: four, config: { maxAutoEffort: 'xhigh' } });
await opt.send('架构设计');
assert.equal(opt.getEffort(), 'xhigh', 'xhigh is opt-in via maxAutoEffort');
const capped = setup(undefined, { levels: four, config: { maxAutoEffort: 'low' } });
await capped.send('排查根因');
assert.equal(capped.getEffort(), 'low', 'maxAutoEffort can cap to low');
const def = setup(undefined, { levels: ['low', 'high'], config: { defaultEffort: 'high' } });
await def.send('你好');
assert.equal(def.getEffort(), 'high', 'defaultEffort can be high');
const cached = setup('low');
await cached.send('你好');
const callsAfterFirst = cached.getLlmCalls();
await cached.send('再试一句');
assert.equal(cached.getLlmCalls(), callsAfterFirst, 'model capability lookup is cached');

const limited = setup(undefined, { levels: ['medium', 'high'] });
await limited.send('你好');
assert.equal(limited.getEffort(), 'medium');
await limited.send('架构设计');
assert.equal(limited.getEffort(), 'high');
const none = setup(undefined, { levels: ['off', 'max'] });
await none.send('证明');
assert.equal(none.selects.length, 0);
assert.equal((await none.invoke('on')).kind, 'error');
const race = setup(undefined, { levels: four });
const late = race.send('架构设计');
race.setEffort('low');
await late;
assert.equal(race.selects.length, 0);
const switched = setup(undefined, { levels: four });
await switched.send('你好');
switched.agent.model.current = () => ({ provider: 'another', model: 'b' });
await switched.send('排查根因');
assert.equal(switched.selects.at(-1).provider, 'another');

// 10. Search loops are capped; infrastructure/user-question failures never escalate effort.
const sf = setup('low', { config: { searchCallLimit: 2 } });
await sf.send('解决这道题');
const failTool = (name, rid) => sf.handlers['tools/result']({ agent: sf.agent, rootCallId: rid, callId: rid, name }, { isError: true });
failTool('ask_user_question', 'ask-1');
failTool('web_search', 'search-1');
failTool('web_fetch', 'fetch-1');
assert.equal(sf.getEffort(), 'low', 'ask timeouts and web failures are not task-complexity failures');
assert.equal(sf.injected.length, 1, 'the second search call injects a stop reminder');
assert.match(sf.injected[0].content[0].text, /停止/);
assert.equal(typeof sf.guard()({ name: 'web_search', agent: sf.agent }), 'string', 'guard blocks further search after the limit');
assert.equal(sf.guard()({ name: 'run_code', agent: sf.agent }), undefined, 'guard only targets search tools');
failTool('run_code', 'code-1');
assert.equal(sf.getEffort(), 'low');
failTool('run_code', 'code-2');
assert.equal(sf.getEffort(), 'high', 'real run_code failures still escalate');
const sl = setup('low', { config: { searchCallLimit: 2 } });
await sl.send('题目');
const okSearch = (rid, name='web_search') => sl.handlers['tools/result']({ agent: sl.agent, rootCallId: rid, callId: rid, name }, { isError: false });
okSearch('s-1'); okSearch('s-1');
assert.equal(sl.injected.length, 0, 'the same root search is counted once');
okSearch('s-2', 'web_fetch');
assert.equal(sl.injected.length, 1);
assert.equal(typeof sl.guard()({ name: 'web_fetch', agent: sl.agent }), 'string');
await sl.send('新的问题');
assert.equal(sl.guard()({ name: 'web_search', agent: sl.agent }), undefined, 'new user message resets the search budget');

for (const d of dirs) rmSync(d, {recursive:true, force:true});
console.log('cost-steward v' + JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version + ' tests passed');
