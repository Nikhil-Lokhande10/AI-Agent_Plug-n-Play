import { Cable, Moon, PanelLeftClose, Pencil, Search, SquarePen, Sun, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { formatInstant } from '../format.js';
import type { ConversationSummary, DevTenantInfo, MeResponse } from '../types.js';
import { Mark } from './Mark.js';

export interface SidebarProps {
  conversations: readonly ConversationSummary[];
  activeId: string | null;
  searchQuery: string;
  hasMore: boolean;
  isLoading: boolean;
  locale?: string | undefined;
  me: MeResponse | null;
  theme: 'light' | 'dark';
  workspaces: readonly DevTenantInfo[];
  workspace: string;
  onCollapse: () => void;
  onToggleTheme: () => void;
  onOpenConnections: () => void;
  onSwitchWorkspace: (slug: string) => void;
  onSearchChange: (q: string) => void;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => Promise<void>;
  onDeleteConversation: (id: string) => Promise<void>;
  onLoadMore: () => void;
}

const midnight = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
const dayOf = (ms: number) => Date.parse(midnight.format(ms));

/** Conversations by age, newest first, the way people look for them. */
function groupByDay(list: readonly ConversationSummary[]): [string, ConversationSummary[]][] {
  const today = dayOf(performance.timeOrigin + performance.now());
  const groups = new Map<string, ConversationSummary[]>();
  for (const c of list) {
    const days = Math.round((today - dayOf(Date.parse(c.updatedAt))) / 86_400_000);
    const name = days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days <= 7 ? 'Previous 7 days' : 'Older';
    groups.set(name, [...(groups.get(name) ?? []), c]);
  }
  return [...groups];
}

export function Sidebar(p: SidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');

  async function commitRename(id: string) {
    const trimmed = draftTitle.trim();
    setEditingId(null);
    if (trimmed) await p.onRenameConversation(id, trimmed);
  }

  const item = (conv: ConversationSummary) => {
    const isActive = conv.id === p.activeId;
    const title = conv.title ?? 'New conversation';
    if (editingId === conv.id)
      return (
        <li key={conv.id}>
          <form
            className="wm-rename"
            onSubmit={(e) => {
              e.preventDefault();
              void commitRename(conv.id);
            }}
          >
            <input
              type="text"
              className="wm-input"
              aria-label={`Rename ${title}`}
              maxLength={120}
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setEditingId(null);
              }}
            />
            <button type="submit" className="wm-btn wm-btn--sm">
              Save
            </button>
          </form>
        </li>
      );
    return (
      <li key={conv.id} className={`wm-conv ${isActive ? 'wm-conv--active' : ''}`.trim()}>
        <button
          type="button"
          className="wm-conv__select"
          aria-current={isActive ? 'page' : undefined}
          title={`${title} (${formatInstant(conv.updatedAt, p.locale)})`}
          onClick={() => p.onSelectConversation(conv.id)}
        >
          {title}
        </button>
        <span className="wm-conv__actions">
          <button
            type="button"
            className="wm-icon wm-icon--sm"
            aria-label={`Rename ${title}`}
            onClick={() => {
              setEditingId(conv.id);
              setDraftTitle(conv.title ?? '');
            }}
          >
            <Pencil size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wm-icon wm-icon--sm"
            aria-label={`Delete ${title}`}
            onClick={() => void p.onDeleteConversation(conv.id)}
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
        </span>
      </li>
    );
  };

  return (
    <aside className="wm-sidebar" aria-label="Conversations">
      <div className="wm-sidebar__top">
        <span className="wm-brand">
          <Mark size={22} /> Wingman
        </span>
        <button type="button" className="wm-icon" aria-label="Hide sidebar" onClick={p.onCollapse}>
          <PanelLeftClose size={18} aria-hidden="true" />
        </button>
      </div>
      <button type="button" className="wm-nav" onClick={p.onNewChat}>
        <SquarePen size={17} aria-hidden="true" /> New chat
      </button>
      <label className="wm-nav wm-nav--search">
        <Search size={17} aria-hidden="true" />
        <input
          type="search"
          aria-label="Search conversations"
          placeholder="Search chats"
          maxLength={200}
          value={p.searchQuery}
          onChange={(e) => p.onSearchChange(e.target.value)}
        />
      </label>

      <nav className="wm-sidebar__list" aria-label="Conversation history">
        {p.conversations.length === 0 && !p.isLoading && (
          <p className="wm-muted wm-sidebar__none">
            {p.searchQuery.trim() ? 'No matching conversations.' : 'Your chats will appear here.'}
          </p>
        )}
        {groupByDay(p.conversations).map(([name, list]) => (
          <section key={name} aria-label={name}>
            <h2>{name}</h2>
            <ul>{list.map(item)}</ul>
          </section>
        ))}
        {p.hasMore && (
          <button type="button" className="wm-btn wm-btn--sm" onClick={p.onLoadMore} disabled={p.isLoading}>
            Load more
          </button>
        )}
      </nav>

      <div className="wm-sidebar__foot">
        <button type="button" className="wm-nav" onClick={p.onOpenConnections}>
          <Cable size={17} aria-hidden="true" /> Connections
        </button>
        <div className="wm-account">
          <span className="wm-avatar" aria-hidden="true">
            {(p.me?.user.ref ?? '?').charAt(0).toUpperCase()}
          </span>
          <span className="wm-account__text">
            <span>{p.me?.user.ref ?? 'Not signed in'}</span>
            {p.workspaces.length > 1 ? (
              <select
                aria-label="Switch workspace"
                value={p.workspace}
                onChange={(e) => p.onSwitchWorkspace(e.target.value)}
              >
                {p.workspaces.map((t) => (
                  <option key={t.slug} value={t.slug}>
                    {t.name}
                  </option>
                ))}
              </select>
            ) : (
              <small>{p.me?.tenant.name}</small>
            )}
          </span>
          <button
            type="button"
            className="wm-icon"
            aria-label={`Switch to ${p.theme === 'light' ? 'dark' : 'light'} theme`}
            onClick={p.onToggleTheme}
          >
            {p.theme === 'light' ? <Moon size={17} aria-hidden="true" /> : <Sun size={17} aria-hidden="true" />}
          </button>
        </div>
      </div>
    </aside>
  );
}
