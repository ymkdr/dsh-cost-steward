// Cost steward client UI: add an "auto effort" action to the model menu.
// DSH exposes no slot inside the three effort rows; this uses the official
// conversation.input.model.options slot rendered under Model / Reasoning effort.
window.__ModuleLoader__.load({
  id: 'dsh-cost-steward',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    function AutoEffortOption(props) {
      const { locked, dismiss, reportFailure, directory, useModel } = props;
      const current = useModel(snapshot => snapshot.current);
      const disabled = locked === true || directory == null || !current;
      const [busy, setBusy] = React.useState(false);
      const [hover, setHover] = React.useState(false);

      const activate = async () => {
        if (busy || disabled) return;
        setBusy(true);
        try {
          // Omit reasoningEffort: DSH treats this as Auto. The Host plugin
          // sees the omission on the next user message and re-enables its
          // task-based effort selection for this session.
          const result = await directory.select({ provider: current.provider, model: current.model });
          if (result === undefined) return;
          if (result.ok) {
            dismiss();
            return;
          }
          reportFailure(`${result.error.code}: ${result.error.message}`);
        } catch (error) {
          reportFailure(String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
      };

      const buttonStyle = {
        boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: '6px',
        width: '100%', minWidth: '100%', height: '34px', padding: '0 8px',
        border: 'none', borderRadius: 'var(--dsw-radius-md)',
        background: hover && !disabled ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
        color: disabled ? 'var(--dsw-alias-label-dimmed)' : 'var(--dsw-alias-label-primary)',
        fontSize: '13px', lineHeight: '20px', fontFamily: 'inherit', textAlign: 'left',
        cursor: disabled || busy ? 'default' : 'pointer',
      };
      return h('button', {
        type: 'button',
        role: 'menuitem',
        disabled: disabled || busy,
        onClick: activate,
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        title: '由省流管家按任务选择下一轮的推理强度',
        style: buttonStyle,
      },
        h('span', { style: { flex: '0 0 auto', whiteSpace: 'nowrap' } }, '自动选档'),
        h('span', { style: { flex: '1 1 auto', minWidth: 0, textAlign: 'right', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, busy ? '处理中…' : '由省流管家按任务决定'));
    }

    return {
      inject: ['slots', 'modelDirectories'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
          name: 'conversation.input.model.options',
          id: 'cost-steward-auto',
          order: 100,
          inject: (sessionId) => {
            const directory = ctx.modelDirectories.directoryFor(sessionId);
            return { directory, hooks: { model: directory.store } };
          },
        }, AutoEffortOption));
      },
    };
  },
});
