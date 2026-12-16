// Cost steward: a small DSH Host plugin with task-aware reasoning effort.
// v0.2.0: no auto off (DSH hides it for DeepSeek Account), respects manual
// effort changes as a per-session lock, and writes a local audit log.

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const inject = ['systemPrompt'];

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
  failureThreshold: 2,
  stepThreshold: 16,
};

const HARD_TASK = /证明|推导|复杂度|性能分析|根因|排查|复现|调试|debug|架构|重构|设计方案|算法设计|深入分析/i;
const RETRY_HINT = /还是(不对|不行|错)|结果不对|没解决|重做|重新(做|算|来)|再(检查|想想)/i;
const UNLOCK_TEXT = /恢复自动选档|解锁自动选档|解锁推理(强度|档位)|cost-steward\s+auto/i;
const LOCK_TEXT = /锁定(当前)?(推理强度|推理档位|档位)|固定(推理强度|推理档位)|cost-steward\s+lock/i;

function classify(text, defaultEffort) {
  const s = (text || '').trim();
  if (RETRY_HINT.test(s)) return { effort: 'high', reason: 'retry' };
  if (HARD_TASK.test(s)) return { effort: 'high', reason: 'hard' };
  return { effort: defaultEffort === 'max' ? 'max' : 'low', reason: 'default' };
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

  // Runtime signals: a failed tool call is a cheap, local sign that the task
  // is not simple. Only escalate in automatic (unlocked) mode; high lasts for
  // the current turn and the next user message starts from classification again.
  const escalateToHigh = (agent, st, sid, reason, extra = {}) => {
    const current = agent?.model?.current?.();
    if (!current || current.provider !== cfg.provider || current.model !== cfg.model) return false;
    if (st.locked || current.reasoningEffort === 'high') return false;
    try {
      agent.model.select({ provider: current.provider, model: current.model, reasoningEffort: 'high' });
    } catch { return false; }
    st.lastAutoEffort = 'high';
    st.updatedAt = Date.now();
    audit({ sessionId: sid, event: 'auto-escalate', reason, from: current.reasoningEffort ?? null, target: 'high', ...extra });
    save();
    return true;
  };

  const seen = new Map(); // agent -> last user message id we handled
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    try {
      if (!agent || !message || message.source?.kind !== 'user') return;
      if (seen.get(agent) === message.id) return;
      seen.set(agent, message.id);
      const content = Array.isArray(message.content) ? message.content : [];
      const text = content
        .filter(block => block?.type === 'text' && typeof block.text === 'string')
        .map(block => block.text)
        .join('\n');
      const current = agent.model?.current?.();
      if (!current || current.provider !== cfg.provider || current.model !== cfg.model) return;
      if (current.reasoningEffort !== undefined && !['off', 'low', 'high', 'max'].includes(current.reasoningEffort)) return;

      const sid = String(agent.session?.id ?? 'unknown');
      let st = state.sessions[sid];
      if (!st) st = state.sessions[sid] = { locked: false, lastAutoEffort: null, updatedAt: Date.now() };
      const cur = current.reasoningEffort ?? null;
      st.failedRoots = []; // each user message starts a new failure window
      const base = { sessionId: sid, messageId: message.id, from: cur };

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
      if (!st.locked && !st.lastAutoEffort && cur && cur !== cfg.defaultEffort) {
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

      const picked = classify(text, cfg.defaultEffort);
      const effort = picked.effort;
      if (!['low', 'high', 'max'].includes(effort)) return;
      if (cur !== effort) {
        try {
          agent.model.select({ provider: current.provider, model: current.model, reasoningEffort: effort });
        } catch {
          audit({ ...base, event: 'select-failed', target: effort });
          return;
        }
      }
      st.lastAutoEffort = effort;
      st.updatedAt = Date.now();
      audit({ ...base, event: 'auto', target: effort, reason: picked.reason, changed: cur !== effort });
      save();
    } catch {
      // A selection problem must never break the user's turn. Leave the
      // existing model selection untouched and let the normal path continue.
    }
  });

  ctx.on('tools/result', (exec, result) => {
    try {
      if (!result?.isError) return;
      const agent = exec?.agent;
      const sid = String(agent?.session?.id ?? '');
      if (!sid) return;
      const st = state.sessions[sid];
      if (!st || st.locked) return;
      const rid = String(exec.rootCallId ?? exec.callId ?? '');
      if (!rid) return;
      if (!Array.isArray(st.failedRoots)) st.failedRoots = [];
      if (st.failedRoots.includes(rid)) return;
      st.failedRoots.push(rid);
      if (st.failedRoots.length > 32) st.failedRoots.shift();
      audit({ sessionId: sid, event: 'tool-failure', callId: rid, tool: exec.name ?? 'unknown', failedRoots: st.failedRoots.length });
      if (st.failedRoots.length >= failureThreshold) {
        escalateToHigh(agent, st, sid, 'tool-failures', { failures: st.failedRoots.length });
      } else {
        save();
      }
    } catch { /* never break tool completion */ }
  });

  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      if (Number(payload?.step) >= stepThreshold) {
        const agent = payload?.agent;
        const sid = String(agent?.session?.id ?? '');
        const st = state.sessions[sid];
        if (st && !st.locked) escalateToHigh(agent, st, sid, 'long-turn', { step: payload.step });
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
      handler: (invocation) => {
        try {
          const agent = invocation?.agent;
          const action = String(invocation?.rawInput ?? '').trim().toLowerCase();
          if (action !== 'on' && action !== 'off') return { kind: 'error', text: '用法：/cost-steward on 或 /cost-steward off' };
          const current = agent?.model?.current?.();
          if (!agent?.session?.id || !current) return { kind: 'error', text: '当前没有可用的模型选择' };
          if (current.provider !== cfg.provider || current.model !== cfg.model) return { kind: 'error', text: '自动选档只适用于配置的 DeepSeek 路由' };
          const sid = String(agent.session.id);
          let st = state.sessions[sid];
          if (!st) st = state.sessions[sid] = { locked: false, lastAutoEffort: null, updatedAt: Date.now() };
          if (action === 'on') {
            agent.model.select({ provider: current.provider, model: current.model });
            st.locked = false;
            st.lastAutoEffort = null;
            st.updatedAt = Date.now();
            audit({ sessionId: sid, event: 'toggle-on' });
            save();
            return { kind: 'success', text: '已开启自动选档；下一条用户消息由省流管家选择推理强度。' };
          }
          const fallback = cfg.defaultEffort === 'max' ? 'low' : cfg.defaultEffort;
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
