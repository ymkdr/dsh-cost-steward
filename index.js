// Cost steward: a small, low-risk DSH Host plugin.
// It adds a short delivery/verification policy and chooses a reasoning effort
// for the next step from the user's message. It never blocks tools or spending.

export const inject = ['systemPrompt'];

const POLICY = [
  '## 省流管家规则',
  '- 用户只给图片、附件或一句很短的请求，而没有说明输出形式和详细程度时，先调用 ask_user_question 问清楚，不要直接开始写文档。给出这些选项：1）只要最终答案；2）答案 + 简要解析；3）完整解答 + 详细解析（文字）；4）完整解答 + 详细解析 + Word 文档。选完再开始。',
  '- 用户已经明确说明输出形式和详细程度时，照做，不要重复询问。用户跳过选项时，在聊天里给“答案 + 简要解析”，不要生成 Word，不要渲染页面。',
  '- 在保证答案质量的前提下避免重复劳动：不要重复读取同一文件或图片，不要重复渲染同一页，不要为已经足够好的答案反复自检。完成后立即给最终答复。',
].join('\n');

const DEFAULTS = {
  enabled: true,
  autoReasoning: true,
  provider: 'deepseek-account',
  model: 'deepseek-flash',
  defaultEffort: 'low',
};

const SIMPLE_TASK = /翻译|润色|改写|校对|排版|格式转换|转成|提取文字|OCR|整理成.*(表格|文字)|重命名/i;
const NEEDS_REASONING = /解释|解析|分析|证明|推导|为什么|原理|步骤|算法|代码|调试|排查|方案|设计/i;
const HARD_TASK = /证明|推导|复杂度|性能分析|根因|排查|复现|调试|debug|架构|重构|设计方案|算法设计|深入分析/i;
const RETRY_HINT = /还是(不对|不行|错)|结果不对|没解决|重做|重新(做|算|来)|再(检查|想想)/i;

function classify(text, imageCount) {
  const s = text.trim();
  if (imageCount > 0 && s.length < 20) return 'low';
  if (RETRY_HINT.test(s)) return 'high';
  if (SIMPLE_TASK.test(s) && !NEEDS_REASONING.test(s) && s.length < 300) return 'off';
  if (HARD_TASK.test(s)) return 'high';
  return null; // use configured default
}

export function apply(ctx, rawConfig = {}) {
  const cfg = { ...DEFAULTS, ...(rawConfig || {}) };
  if (cfg.enabled === false) return;

  ctx.systemPrompt.section({ name: 'cost-steward:policy', order: 9500, text: POLICY });
  if (cfg.autoReasoning === false) return;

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
      const imageCount = content.filter(block => block?.type === 'image' || block?.type === 'image_url' || block?.type === 'input_image').length;
      const picked = classify(text, imageCount);
      const effort = picked ?? cfg.defaultEffort;
      const current = agent.model?.current?.();
      if (!current || current.provider !== cfg.provider || current.model !== cfg.model) return;
      if (!['off', 'low', 'high'].includes(effort)) return;
      if (current.reasoningEffort === effort) return;
      agent.model.select({ provider: current.provider, model: current.model, reasoningEffort: effort });
    } catch {
      // A selection problem must never break the user's turn. Leave the
      // existing model selection untouched and let the normal path continue.
    }
  });
}
