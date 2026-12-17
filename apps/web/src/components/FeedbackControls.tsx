import { MessageSquareText, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import type { Feedback } from '../types.js';

export interface FeedbackControlsProps {
  runId: string;
  feedback: Feedback | null;
  onSaveFeedback: (runId: string, feedback: Feedback) => Promise<void>;
  onClearFeedback: (runId: string) => Promise<void>;
}

export function FeedbackControls({ runId, feedback, onSaveFeedback, onClearFeedback }: FeedbackControlsProps) {
  const [commentOpen, setCommentOpen] = useState(false);
  const [pendingRating, setPendingRating] = useState<'up' | 'down'>(feedback?.rating ?? 'up');
  const [commentText, setCommentText] = useState(feedback?.comment ?? '');
  const [busy, setBusy] = useState(false);

  async function handleThumb(rating: 'up' | 'down') {
    if (feedback?.rating === rating && !commentOpen) {
      setBusy(true);
      try {
        await onClearFeedback(runId);
        setCommentText('');
      } finally {
        setBusy(false);
      }
      return;
    }
    setPendingRating(rating);
    setBusy(true);
    try {
      await onSaveFeedback(runId, {
        rating,
        comment: commentText.trim().length > 0 ? commentText.trim() : null,
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleCommentSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await onSaveFeedback(runId, {
        rating: feedback?.rating ?? pendingRating,
        comment: commentText.trim().length > 0 ? commentText.trim() : null,
      });
      setCommentOpen(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wm-feedback">
      <div className="wm-row">
        <button
          type="button"
          className="wm-icon"
          aria-label="Helpful answer"
          aria-pressed={feedback?.rating === 'up'}
          disabled={busy}
          onClick={() => void handleThumb('up')}
        >
          <ThumbsUp size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="wm-icon"
          aria-label="Unhelpful answer"
          aria-pressed={feedback?.rating === 'down'}
          disabled={busy}
          onClick={() => void handleThumb('down')}
        >
          <ThumbsDown size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="wm-icon"
          aria-label={feedback?.comment ? 'Edit comment' : 'Add comment'}
          aria-expanded={commentOpen}
          onClick={() => {
            setCommentText(feedback?.comment ?? '');
            setPendingRating(feedback?.rating ?? 'down');
            setCommentOpen((v) => !v);
          }}
        >
          <MessageSquareText size={16} aria-hidden="true" />
        </button>
      </div>

      {commentOpen && (
        <form
          onSubmit={(e) => void handleCommentSubmit(e)}
          style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}
        >
          <input
            type="text"
            className="wm-input"
            aria-label="Feedback comment"
            placeholder="Optional comment for review…"
            maxLength={1000}
            value={commentText}
            onChange={(e) => setCommentText(e.target.value)}
            style={{ minWidth: '16rem', flex: 1 }}
          />
          <button type="submit" className="wm-btn wm-btn--sm wm-btn--primary" disabled={busy}>
            Save feedback
          </button>
        </form>
      )}
    </div>
  );
}
