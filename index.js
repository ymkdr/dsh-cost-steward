// Cost steward: a small DSH Host plugin with task-aware reasoning effort.
// v0.2.0: no auto off (DSH hides it for DeepSeek Account), respects manual
// effort changes as a per-session lock, and writes a local audit log.

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const inject = ['systemPrompt', 'llm'];

const POLICY = [
  '## 省流管家规则',
  '- 只有用户给了图片或附件却没说明想要什么输出，或只含糊说“把这份做成答案/写一份文档”而可能产出整份大文档时，才先调用 ask_user_question 确认深度（只要答案 / 答案+简要解析 / 完整解答+详细解析 / 完整解答+详细解析+Word 文档）。普通文字问题、概念解释、公式问答和简短翻译直接回答，不要为了短问题停一轮询问。',
  '- 用户已经明确说明输出形式和详细程度时照做，不要重复询问。用户跳过选项时，在聊天里给“答案 + 简要解析”，不要生成 Word，不要渲染页面。',
  '- 在保证答案质量的前提下避免重复劳动：不要重复读取同一文件或图片，不要重复渲染同一页，不要为已经足够好的答案反复自检。完成后立即给最终答复。',
].join('\n');

const DEFAULTS = {
  enabled: true,
  autoReasoning: true,
  provider: 'deepseek-account',
  model: 'deepseek-flash',
  defaultEffort: 'low',
  maxAutoEffort: 'high',
  failureThreshold: 2,
  stepThreshold: 16,
};

const HARD_TASK = /证明|推导|复杂度|性能分析|根因|排查|复现|调试|debug|架构|重构|设计方案|算法设计|深入分析/i;
const RETRY_HINT = /还是(不对|不行|错)|结果不对|没解决|重做|重新(做|算|来)|再(检查|想想)/i;
const UNLOCK_TEXT = /恢复自动选档|解锁自动选档|解锁推理(强度|档位)|cost-steward\s+auto/i;
const LOCK_TEXT = /锁定(当前)?(推理强度|推理档位|档位)|固定(推理强度|推理档位)|cost-steward\s+lock/i;

const ORDER = ['low', 'medium', 'high', 'xhigh'];
const EXTREME = /架构设计|设计.{0,8}架构|疑难.{0,8}(bug|故障)|多次失败|反复失败|system design|distributed architecture/i;
const ROUTINE = /修改|编写|实现|整理|写代码|写.{0,8}脚本|计算|修复|添加功能|implement|edit code|write a script/i;

function fit(levels, desired) {
  // Prefer the nearest cheaper tier, never opt into off or max.
  const rank = ORDER.indexOf(desired);
  return levels.filter(id => ORDER.indexOf(id) <= rank).at(-1) ?? levels[0];
}

function sameSelection(a, b) {
  return a?.provider === b.provider && a.model === b.model && a.reasoningEffort === b.reasoningEffort;
}

function classify(text, defaultEffort) {
  const s = (text || '').trim();
  if (EXTREME.test(s)) return { effort: 'xhigh', reason: 'extreme' };
  if (RETRY_HINT.test(s)) return { effort: 'high', reason: 'retry' };
  if (HARD_TASK.test(s)) return { effort: 'high', reason: 'hard' };
  if (ROUTINE.test(s)) return { effort: 'medium', reason: 'routine' };
  return { effort: defaultEffort, reason: 'default' };
}

function loadState(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed?.version === 1 && parsed.sessions && typeof parsed.sessions === 'object') return parsed;
  } catch { /* first run */ }
  return { version: 1, sessions: {} };
}

export function apply(ctx, rawConfig = {}) {
  const cfg = { ...DEFAULTS, ...(rawConfig || {}) };
  if (cfg.enabled === false) return;

  ctx.systemPrompt.section({ name: 'cost-steward:policy', order: 9500, text: POLICY });
  if (cfg.autoReasoning === false) return;

  const stateDir = cfg.stateDir || join(homedir(), '.dsh', 'cost-steward');
  const stateFile = join(stateDir, 'state.json');
  const auditFile = join(stateDir, 'audit.jsonl');
  let state = loadState(stateFile);

  const save = () => {
    try {
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(stateFile, JSON.stringify(state), 'utf8');
    } catch { /* state is optional; never break a turn */ }
  };
  const audit = (entry) => {
    try {
      mkdirSync(stateDir, { recursive: true });
      appendFileSync(auditFile, JSON.stringify({ time: new Date().toISOString(), ...entry }) + '\n', 'utf8');
    } catch { /* audit is optional */ }
  };

  const failureThreshold = Number(cfg.failureThreshold) > 0 ? Number(cfg.failureThreshold) : Infinity;
  const stepThreshold = Number(cfg.stepThreshold) > 0 ? Number(cfg.stepThreshold) : Infinity;
  const autoCap = ['low', 'medium', 'high', 'xhigh'].includes(cfg.maxAutoEffort) ? cfg.maxAutoEffort : 'high';
  const autoCapIndex = ORDER.indexOf(autoCap);

  const legacy = c => c.provider === cfg.provider && c.model === cfg.model;
  const active = new WeakMap();
  const pending = new WeakMap();
  const tierCache = new Map();
  const TIER_CACHE_MS = 5 * 60 * 1000;
  async function tiers(c) {
    const key = c.provider + '\0' + c.model;
    const now = Date.now();
    const cached = tierCache.get(key);
    if (cached && cached.expires > now) return cached.levels;
    const info = await ctx.llm.resolveModelInfo(c.provider, c.model, AbortSignal.timeout(3000));
    const ids = info.reasoning?.efforts.map(e => e.id) ?? [];
    const levels = ORDER.filter(id => ids.includes(id));
    tierCache.set(key, { levels, expires: now + TIER_CACHE_MS });
    return levels;
  }

  function session(sid, current) {
    const route = JSON.stringify([current.provider, current.model]);
    let st = state.sessions[sid];
    if (!st || (st.route ? st.route !== route : !legacy(current))) {
      st = state.sessions[sid] = { locked: false, lastAutoEffort: null, updatedAt: Date.now() };
    }
    st.route = route;
    return st;
  }

  // Runtime signals: a failed tool call is a cheap, local sign that the task
  // is not simple. Only escalate in automatic (unlocked) mode; high lasts for
  // the current turn and the next user message starts from classification again.
  const escalate = (agent, st, sid, reason, extra = {}) => {
    const current = agent?.model?.current?.();
    const turn = active.get(agent);
    if (!turn || turn.st !== st || st.locked || !sameSelection(current, turn.selection)) return false;
    const desired = extra.failures >= 2 * failureThreshold ? 'xhigh' : 'high';
    let target = fit(turn.levels, desired);
    if (ORDER.indexOf(target) > autoCapIndex) target = fit(turn.levels, autoCap);
    if (ORDER.indexOf(target) <= ORDER.indexOf(current.reasoningEffort)) return false;
    try {
      agent.model.select({ provider: current.provider, model: current.model, reasoningEffort: target });
    } catch { return false; }
    turn.selection = { ...current, reasoningEffort: target };
    st.lastAutoEffort = target;
    st.updatedAt = Date.now();
    audit({ sessionId: sid, event: 'auto-escalate', reason, from: current.reasoningEffort ?? null, target, ...extra });
    save();
    return true;
  };

  const seen = new WeakMap(); // agent -> last user message id we handled
  async function handleMessage(agent, message) {
    try {
      seen.set(agent, message.id);
      const content = Array.isArray(message.content) ? message.content : [];
      const text = content
        .filter(block => block?.type === 'text' && typeof block.text === 'string')
        .map(block => block.text)
        .join('\n');
      const current = agent.model?.current?.();
      active.delete(agent);
      if (!current) return;
      const levels = await tiers(current);
      if (!levels.length || seen.get(agent) !== message.id || !sameSelection(agent.model.current(), current)) return;
      const sid = String(agent.session.id);
      const st = session(sid, current);
      const cur = current.reasoningEffort ?? null;
      st.failedRoots = []; // each user message starts a new failure window
      const base = { provider: current.provider, model: current.model, sessionId: sid, messageId: message.id, from: cur };

      // Omitted effort is DSH's Auto: let automatic selection take over again.
      if (cur === null) {
        st.locked = false;
        st.lastAutoEffort = null;
        audit({ ...base, event: 'auto-mode' });
      }

      if (UNLOCK_TEXT.test(text)) {
        st.locked = false;
        st.lastAutoEffort = cur;
        st.updatedAt = Date.now();
        audit({ ...base, event: 'unlock-command' });
      } else if (LOCK_TEXT.test(text)) {
        st.locked = true;
        st.lastAutoEffort = null;
        st.updatedAt = Date.now();
        audit({ ...base, event: 'lock-command' });
        save();
        return;
      }

      if (!st.locked && st.lastAutoEffort && cur !== st.lastAutoEffort) {
        st.locked = true;
        st.lastAutoEffort = null;
        st.updatedAt = Date.now();
        audit({ ...base, event: 'manual-change', note: 'manual effort override; session locked' });
        save();
        return;
      }
      if (!st.locked && !st.lastAutoEffort && cur && (!legacy(current) || cur !== cfg.defaultEffort)) {
        st.locked = true;
        st.updatedAt = Date.now();
        audit({ ...base, event: 'manual-initial', note: 'session starts with a non-default effort; locked' });
        save();
        return;
      }
      if (st.locked) {
        audit({ ...base, event: 'skip-locked' });
        return;
      }

      const availableDefault = fit(levels, cfg.defaultEffort);
      const picked = classify(text, availableDefault);
      let effort = fit(levels, picked.effort);
      if (picked.reason !== 'default' && ORDER.indexOf(effort) > autoCapIndex) effort = fit(levels, autoCap);
      if (cur !== effort) {
        try {
          agent.model.select({ provider: current.provider, model: current.model, reasoningEffort: effort });
        } catch {
          audit({ ...base, event: 'select-failed', target: effort });
          return;
        }
      }
      active.set(agent, { st, levels, selection: { ...current, reasoningEffort: effort } });
      st.lastAutoEffort = effort;
      st.updatedAt = Date.now();
      audit({ ...base, event: 'auto', target: effort, reason: picked.reason, changed: cur !== effort });
      save();
    } catch {
      // A selection problem must never break the user's turn. Leave the
      // existing model selection untouched and let the normal path continue.
    }
  }

  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    if (!agent || message?.source?.kind !== 'user' || seen.get(agent) === message.id) return;
    const job = handleMessage(agent, message);
    pending.set(agent, job);
    return job;
  });

  ctx.on('tools/result', (exec, result) => {
    try {
      if (!result?.isError) return;
      const agent = exec?.agent;
      const sid = String(agent?.session?.id ?? '');
      if (!sid) return;
      const st = state.sessions[sid];
      if (!st || st.locked || active.get(agent)?.st !== st) return;
      const rid = String(exec.rootCallId ?? exec.callId ?? '');
      if (!rid) return;
      if (!Array.isArray(st.failedRoots)) st.failedRoots = [];
      if (st.failedRoots.includes(rid)) return;
      st.failedRoots.push(rid);
      if (st.failedRoots.length > 32) st.failedRoots.shift();
      audit({ sessionId: sid, event: 'tool-failure', callId: rid, tool: exec.name ?? 'unknown', failedRoots: st.failedRoots.length });
      if (st.failedRoots.length >= failureThreshold) {
        escalate(agent, st, sid, 'tool-failures', { failures: st.failedRoots.length });
      } else {
        save();
      }
    } catch { /* never break tool completion */ }
  });

  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      await pending.get(payload?.agent);
      if (Number(payload?.step) >= stepThreshold) {
        const agent = payload?.agent;
        const sid = String(agent?.session?.id ?? '');
        const st = state.sessions[sid];
        if (st && !st.locked) escalate(agent, st, sid, 'long-turn', { step: payload.step });
      }
    } catch { /* selection is optional */ }
    return next();
  });

  // The client toggle invokes this through ctx.remote.commands.execute; no
  // chat message or extra model turn is created. The state both changes the
  // model selection and the session's manual/automatic lock.
  ctx.inject(['commands'], (commandCtx) => {
    commandCtx.commands.register({
      name: 'cost-steward',
      description: '省流管家：开启或关闭自动选档（on / off）',
      input: { hint: 'on | off' },
      handler: async (invocation) => {
        try {
          const agent = invocation?.agent;
          const action = String(invocation?.rawInput ?? '').trim().toLowerCase();
          if (action !== 'on' && action !== 'off') return { kind: 'error', text: '用法：/cost-steward on 或 /cost-steward off' };
          const current = agent?.model?.current?.();
          if (!agent?.session?.id || !current) return { kind: 'error', text: '当前没有可用的模型选择' };
          const levels = await tiers(current);
          if (!levels.length || !sameSelection(agent.model.current(), current)) return { kind: 'error', text: '模型已切换或没有可用的推理档位' };
          active.delete(agent);
          const sid = String(agent.session.id);
          const st = session(sid, current);
          if (action === 'on') {
            agent.model.select({ provider: current.provider, model: current.model });
            st.locked = false;
            st.lastAutoEffort = null;
            st.updatedAt = Date.now();
            audit({ sessionId: sid, event: 'toggle-on' });
            save();
            return { kind: 'success', text: '已开启自动选档；下一条用户消息由省流管家选择推理强度。' };
          }
          const fallback = fit(levels, cfg.defaultEffort);
          agent.model.select({ provider: current.provider, model: current.model, reasoningEffort: fallback });
          st.locked = true;
          st.lastAutoEffort = null;
          st.updatedAt = Date.now();
          audit({ sessionId: sid, event: 'toggle-off', target: fallback });
          save();
          return { kind: 'success', text: '已关闭自动选档，推理强度恢复为 ' + fallback + '。' };
        } catch (error) {
          return { kind: 'error', text: String(error?.message ?? error) };
        }
      },
    });
  });
}
