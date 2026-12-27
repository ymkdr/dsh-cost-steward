// Cost steward client UI: add an "auto effort" action to the model menu,
// with a visible enabled / disabled state.
window.__ModuleLoader__.load({
  id: 'dsh-cost-steward',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    // The UI state mirrors what the user did in the menu. Host-side text
    // commands can still change the lock; the menu re-syncs after a manual
    // effort selection. New sessions start in automatic mode.
    const autoBySession = new Map();
    const autoSubscribers = new Map();
    const watchedDirectories = new WeakSet();

    const storageKey = sessionId => 'dsh-cost-steward:auto:' + sessionId;

    function readAuto(sessionId) {
      if (autoBySession.has(sessionId)) return autoBySession.get(sessionId);
      let value = true;
      try {
        const raw = window.localStorage.getItem(storageKey(sessionId));
        if (raw === '0') value = false;
      } catch { /* localStorage can be unavailable */ }
      autoBySession.set(sessionId, value);
      return value;
    }

    function setAuto(sessionId, value) {
      if (readAuto(sessionId) === value) return;
      autoBySession.set(sessionId, value);
      try { window.localStorage.setItem(storageKey(sessionId), value ? '1' : '0'); } catch { /* optional */ }
      const subscribers = autoSubscribers.get(sessionId);
      if (subscribers) for (const fn of subscribers) fn();
    }

    function subscribeAuto(sessionId, fn) {
      let subscribers = autoSubscribers.get(sessionId);
      if (!subscribers) { subscribers = new Set(); autoSubscribers.set(sessionId, subscribers); }
      subscribers.add(fn);
      return () => { subscribers.delete(fn); };
    }

    function watchDirectory(sessionId, directory) {
      if (watchedDirectories.has(directory)) return;
      watchedDirectories.add(directory);
      directory.store.subscribe(() => {
        const pending = directory.store.getSnapshot()?.pending;
        if (!pending) return;
        // Selecting an explicit effort in the normal menu means the user
        // wants a manual level. Selecting with omitted effort is Auto.
        setAuto(sessionId, pending.reasoningEffort === undefined);
      });
    }

    function AutoEffortOption(props) {
      const { locked, reportFailure, directory, sessionId, execute } = props;
      // DSH 0.4 removed the slot-provided useModel hook. Read the same model
      // directory store directly so the option still follows route/effort changes.
      const modelStore = directory && directory.store;
      const subscribeModel = React.useCallback((listener) => modelStore ? modelStore.subscribe(listener) : () => {}, [modelStore]);
      const readCurrent = React.useCallback(() => modelStore ? modelStore.getSnapshot()?.current ?? null : null, [modelStore]);
      const current = React.useSyncExternalStore(subscribeModel, readCurrent, readCurrent);
      const disabled = locked === true || directory == null || !current;
      const [busy, setBusy] = React.useState(false);
      const [hover, setHover] = React.useState(false);
      const [autoOn, setAutoOn] = React.useState(() => readAuto(sessionId));

      React.useEffect(() => subscribeAuto(sessionId, () => setAutoOn(readAuto(sessionId))), [sessionId]);

      const activate = async () => {
        if (busy || disabled) return;
        setBusy(true);
        const want = !autoOn;
        try {
          // Host command changes both the model selection and the persisted
          // lock. On -> Auto (omitted effort); Off -> default effort + manual lock.
          const answered = await execute('/cost-steward ' + (want ? 'on' : 'off'));
          if (answered === undefined || answered.ok !== true) throw new Error(answered?.error?.message ?? 'command failed');
          if (answered.value === undefined) throw new Error('cost-steward command not found');
          const result = answered.value.result ?? answered.value;
          if (result.kind === 'error') throw new Error(result.text || 'cost-steward command failed');
          setAuto(sessionId, want);
          // Keep the menu open so the changed state is visible immediately.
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
      const label = autoOn ? '✓ 自动选档' : '自动选档';
      const value = busy ? '处理中…' : autoOn ? '已启用 · 下一条消息按任务选' : '未启用 · 点击启用';
      return h('button', {
        type: 'button',
        role: 'menuitem',
        disabled: disabled || busy,
        onClick: activate,
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        title: autoOn ? '自动选档已启用：由省流管家按任务选择下一轮的推理强度' : '自动选档未启用：点击后由省流管家按任务选择推理强度',
        'aria-label': label + '，' + value,
        style: buttonStyle,
      },
        h('span', { style: { flex: '0 0 auto', whiteSpace: 'nowrap', fontWeight: autoOn ? 600 : 400 } }, label),
        h('span', { style: { flex: '1 1 auto', minWidth: 0, textAlign: 'right', fontSize: '11px', color: autoOn ? 'var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary))' : 'var(--dsw-alias-label-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, value));
    }

    return {
      inject: ['slots', 'modelDirectories', 'remote', 'remote:commands'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
          name: 'conversation.input.model.options',
          id: 'cost-steward-auto',
          order: 100,
          inject: (sessionId) => {
            const directory = ctx.modelDirectories.directoryFor(sessionId);
            watchDirectory(sessionId, directory);
            return { sessionId, directory, execute: (line) => ctx.remote.commands.execute(sessionId, line, []) };
          },
        }, AutoEffortOption));
      },
    };
  },
});
