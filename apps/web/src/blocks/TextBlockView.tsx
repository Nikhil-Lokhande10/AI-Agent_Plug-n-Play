import Markdown from 'react-markdown';

export interface TextBlockViewProps {
  text: string;
  origin?: 'general' | undefined;
}

function safeUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (trimmed.startsWith('#') || trimmed.startsWith('/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
      return trimmed;
    }
  } catch {
    // Relative path without scheme or malformed URL: block unsafe scheme characters.
    if (!trimmed.includes(':')) return trimmed;
  }
  return '';
}

export function TextBlockView({ text, origin }: TextBlockViewProps) {
  return (
    <div className="wm-text-block">
      {origin === 'general' && (
        <div style={{ marginBottom: '0.4rem' }}>
          <span className="wm-badge wm-badge--general">General answer — not from your data</span>
        </div>
      )}
      <div className="wm-markdown">
        <Markdown skipHtml urlTransform={safeUrlTransform}>
          {text}
        </Markdown>
      </div>
    </div>
  );
}
