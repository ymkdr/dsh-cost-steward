import assert from 'node:assert/strict';
import { apply } from './index.js';
function setup(current, effort) {
  const handlers = {}; const sections = []; const selects = []; let state = current;
  const ctx = { systemPrompt: { section: s => sections.push(s) }, on: (n,h) => { handlers[n] = h; } };
  apply(ctx, {});
  const agent = { model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: state }), select: s => { state = s.reasoningEffort; selects.push(s); } } };
  let n=0; const send = (text, blocks) => handlers['agent/inbox/inserted']({agent, message:{id:'m'+(++n), source:{kind:'user'}, content: blocks ?? [{type:'text',text}]}});
  return { sections, selects, send, agent };
}
let t = setup('low');
t.send('翻译这段话'); assert.equal(t.selects.at(-1).reasoningEffort, 'off');
t.send('请证明这个定理'); assert.equal(t.selects.at(-1).reasoningEffort, 'high');
t.send('帮我写一份试卷答案'); assert.equal(t.selects.at(-1).reasoningEffort, 'low');
t.send('', [{type:'image'}]); assert.equal(t.selects.length, 3);
t.send('还是不对，再检查一下'); assert.equal(t.selects.at(-1).reasoningEffort, 'high');
let u = setup('low'); u.send('解释一下这段代码'); assert.equal(u.selects.length, 0);
let v = setup('low'); v.agent.model.current = () => ({provider:'other', model:'x'}); v.send('证明这个定理'); assert.equal(v.selects.length, 0);
assert.ok(t.sections.some(s => s.text.includes('ask_user_question') && s.order === 9500));
console.log('classify + selection mock tests passed');