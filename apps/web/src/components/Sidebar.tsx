import { useState } from 'react';
import { formatInstant } from '../format.js';
import type { ConversationSummary } from '../types.js';

export interface SidebarProps {
  conversations: readonly ConversationSummary[];
  activeId: string | null;
  searchQuery: string;
  hasMore: boolean;
  isLoading: boolean;
  locale?: string | undefined;
  collapsed?: boolean | undefined;
  onSearchChange: (q: string) => void;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => Promise<void>;
  onDeleteConversation: (id: string) => Promise<void>;
  onLoadMore: () => void;
}

export function Sidebar({
  conversations,
  activeId,
  searchQuery,
  hasMore,
  isLoading,
  locale,
  collapsed,
  onSearchChange,
  onNewChat,
  onSelectConversation,
  onRenameConversation,
  onDeleteConversation,
  onLoadMore,
}: SidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');

  async function commitRename(id: string) {
    const trimmed = draftTitle.trim();
    setEditingId(null);
    if (!trimmed) return;
    await onRenameConversation(id, trimmed);
  }

  return (
    <aside className={`wm-sidebar ${collapsed ? 'wm-sidebar--collapsed' : ''}`.trim()} aria-label="Conversations">
      <div className="wm-sidebar__top">
        <button type="button" className="wm-btn wm-btn--primary" onClick={onNewChat}>
          + New chat
        </button>
        <input
          type="search"
          className="wm-input"
          aria-label="Search conversations"
          placeholder="Search conversations…"
          maxLength={200}
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
        />
      </div>

      <ul className="wm-sidebar__list" aria-label="Conversation history">
        {conversations.length === 0 && !isLoading && (
          <li style={{ padding: '0.75rem', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
            {searchQuery.trim() ? 'No matching conversations.' : 'No conversations yet.'}
          </li>
        )}
        {conversations.map((conv) => {
          const isActive = conv.id === activeId;
          const displayTitle = conv.title ?? 'New conversation';
          const isEditing = editingId === conv.id;

          return (
            <li key={conv.id} className={`wm-conv-item ${isActive ? 'wm-conv-item--active' : ''}`.trim()}>
              {isEditing ? (
                <form
                  style={{ display: 'flex', gap: '0.25rem', flex: 1, minWidth: 0 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void commitRename(conv.id);
                  }}
                >
                  <input
                    type="text"
                    className="wm-input"
                    style={{ flex: 1, minWidth: 0 }}
                    aria-label={`Rename ${displayTitle}`}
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
              ) : (
                <>
                  <button
                    type="button"
                    className="wm-conv-select"
                    aria-current={isActive ? 'page' : undefined}
                    title={`${displayTitle} (${formatInstant(conv.updatedAt, locale)})`}
                    onClick={() => onSelectConversation(conv.id)}
                  >
                    {displayTitle}
                  </button>
                  <button
                    type="button"
                    className="wm-btn wm-btn--sm"
                    aria-label={`Rename ${displayTitle}`}
                    onClick={() => {
                      setEditingId(conv.id);
                      setDraftTitle(conv.title ?? '');
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="wm-btn wm-btn--sm wm-btn--danger"
                    aria-label={`Delete ${displayTitle}`}
                    onClick={() => void onDeleteConversation(conv.id)}
                  >
                    Del
                  </button>
                </>
              )}
            </li>
          );
        })}
      </ul>

      {hasMore && (
        <div style={{ padding: '0.5rem', borderTop: '1px solid var(--border-color)' }}>
          <button type="button" className="wm-btn" style={{ width: '100%' }} onClick={onLoadMore} disabled={isLoading}>
            Load more
          </button>
        </div>
      )}
    </aside>
  );
}
