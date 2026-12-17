import {
  AppWindow,
  Check,
  CircleAlert,
  CircleStop,
  Hand,
  Keyboard,
  LoaderCircle,
  type LucideIcon,
  MousePointerClick,
  MoveVertical,
  Timer,
  Type,
} from 'lucide-react';
import type { PcAction, PcConfirm, PcOutcome, PcTask } from '../types.js';

const ICONS: Record<string, LucideIcon> = {
  open_app: AppWindow,
  focus_app: AppWindow,
  close_app: AppWindow,
  click: MousePointerClick,
  move: MousePointerClick,
  drag: MousePointerClick,
  scroll: MoveVertical,
  type: Type,
  key: Keyboard,
  wait: Timer,
};

/** A step in plain words. Typed text arrives masked, so it is only counted. */
export function describeAction(a: PcAction, target: string | null): { done: string; will: string } {
  const on = target ? ` “${target}”` : ' a spot on the screen';
  const keys = (a.keys ?? []).map((k) => k.charAt(0).toUpperCase() + k.slice(1)).join(' + ');
  switch (a.kind) {
    case 'open_app':
      return { done: `Opened ${a.app}`, will: `open ${a.app}` };
    case 'focus_app':
      return { done: `Switched to ${a.app}`, will: `switch to ${a.app}` };
    case 'close_app':
      return { done: `Closed ${a.app}`, will: `close ${a.app}` };
    case 'click':
      return {
        done: `${a.count === 2 ? 'Double-clicked' : 'Clicked'}${on}`,
        will: `${a.count === 2 ? 'double-click' : 'click'}${on}`,
      };
    case 'type':
      return target
        ? { done: `Typed into “${target}”`, will: `type into “${target}”` }
        : { done: 'Typed text', will: 'type text' };
    case 'key':
      return { done: `Pressed ${keys}`, will: `press ${keys}` };
    case 'scroll':
      return { done: 'Scrolled', will: 'scroll' };
    case 'drag':
      return { done: 'Dragged', will: 'drag' };
    case 'wait':
      return { done: 'Waited a moment', will: 'wait' };
    default:
      return { done: 'Moved the pointer', will: 'move the pointer' };
  }
}

const OUTCOME: Record<PcOutcome, { title: string; icon: LucideIcon; tone: string }> = {
  completed: { title: 'Finished', icon: Check, tone: 'good' },
  stopped: { title: 'Stopped', icon: CircleStop, tone: 'quiet' },
  limit: { title: 'Stopped at the time or step limit', icon: Timer, tone: 'warn' },
  refused: { title: 'Wingman could not find an allowed way to do this', icon: CircleAlert, tone: 'warn' },
  failed: { title: 'The PC did not respond', icon: CircleAlert, tone: 'warn' },
  handback: { title: 'Over to you', icon: Hand, tone: 'warn' },
};
const EFFECT: Record<string, string> = {
  send: 'This sends something.',
  submit: 'This submits a form.',
  delete: 'This deletes something.',
  pay: 'This makes a payment.',
  install: 'This installs something.',
  settings: 'This changes a setting.',
  unknown: 'Wingman cannot tell what is there.',
};

export interface PcTaskViewProps {
  task: PcTask;
  onDecide: (c: PcConfirm, decision: 'approve' | 'deny') => void;
}

export function PcTaskView({ task, onDecide }: PcTaskViewProps) {
  const { confirm, done } = task;
  const end = done ? OUTCOME[done.outcome] : null;
  return (
    <article className="wm-turn" aria-label="PC task">
      <div className="wm-question-bubble">
        <div>{task.goal}</div>
        <small>On {task.device}</small>
      </div>
      <div className="wm-task">
        <ol className="wm-task__steps" aria-live="polite">
          {task.steps.map((s) => {
            const Icon = s.ok ? (ICONS[s.action.kind] ?? MousePointerClick) : CircleAlert;
            return (
              <li key={s.n} className={s.ok ? '' : 'wm-task__bad'}>
                <span className="wm-task__icon">
                  <Icon size={15} aria-hidden="true" />
                </span>
                <span>
                  {s.ok
                    ? describeAction(s.action, s.target).done
                    : `Could not ${describeAction(s.action, s.target).will}`}
                  {!s.ok && s.error && <small>{s.error}</small>}
                </span>
                {s.app && <span className="wm-task__app">{s.app}</span>}
              </li>
            );
          })}
          {!done && !confirm && (
            <li className="wm-task__now">
              <span className="wm-task__icon">
                <LoaderCircle size={15} className="wm-spin" aria-hidden="true" />
              </span>
              <span>{task.steps.length === 0 ? 'Looking at the screen' : 'Deciding the next step'}</span>
            </li>
          )}
        </ol>

        {confirm && (
          <section className="wm-approve" aria-label="Approval needed">
            <p>
              <strong>
                Wingman wants to {describeAction(confirm.action, confirm.target).will}
                {confirm.app && !confirm.action.app ? ` in ${confirm.app}` : ''}.
              </strong>{' '}
              {EFFECT[confirm.effect] ?? ''} It waits 2 minutes, then stops.
            </p>
            {confirm.fields && confirm.fields.length > 0 && (
              <dl className="wm-approve__form">
                {confirm.fields.map((f) => (
                  <div key={f.name}>
                    <dt>{f.name}</dt>
                    <dd>{f.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            <div className="wm-row">
              <button type="button" className="wm-btn wm-btn--primary" onClick={() => onDecide(confirm, 'approve')}>
                Allow once
              </button>
              <button type="button" className="wm-btn" onClick={() => onDecide(confirm, 'deny')}>
                Don’t allow
              </button>
            </div>
          </section>
        )}

        {done && end && (
          <div className={`wm-task__end wm-task__end--${end.tone}`} role="status">
            <end.icon size={17} aria-hidden="true" />
            <div>
              <strong>{end.title}</strong>
              <p>{done.reason}</p>
              {done.outcome === 'completed' && (
                <small className="wm-muted">This is what the model read on the screen. Check anything important.</small>
              )}
            </div>
          </div>
        )}
      </div>
    </article>
  );
}
