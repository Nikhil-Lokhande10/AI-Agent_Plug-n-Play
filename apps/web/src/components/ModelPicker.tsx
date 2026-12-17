import { Check, ChevronDown, Eye } from 'lucide-react';
import { type KeyboardEvent, useState } from 'react';
import type { ModelInfo } from '../types.js';
import { Popover } from './Popover.js';

export interface ModelPickerProps {
  models: readonly ModelInfo[];
  selected: string | null;
  /** PC control needs a model that can see; the others stay listed, with the reason. */
  needsVision: boolean;
  onSelect: (id: string) => void;
}

export function ModelPicker({ models, selected, needsVision, onSelect }: ModelPickerProps) {
  const [query, setQuery] = useState('');
  if (models.length === 0) return null;
  const current = models.find((m) => m.id === selected);
  const shown = models.filter((m) => m.id.toLowerCase().includes(query.trim().toLowerCase()));

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const i = rows.indexOf(document.activeElement as HTMLButtonElement);
    rows[(i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
  }

  return (
    <Popover
      label={`Model: ${current?.id ?? 'choose a model'}`}
      align="end"
      className="wm-ghost wm-model"
      trigger={
        <>
          <span className="wm-model__name">{current?.id ?? 'Choose a model'}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </>
      }
    >
      {(close) => (
        // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between the buttons inside
        <div className="wm-models" onKeyDown={onKeyDown}>
          <p className="wm-menu__title">{needsVision ? 'Model that reads your screen' : 'Model'}</p>
          {models.length > 6 && (
            <input
              type="search"
              className="wm-input"
              aria-label="Search models"
              placeholder="Search models"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          {shown.map((m) => (
            <button
              key={m.id}
              type="button"
              className="wm-models__row"
              aria-pressed={m.id === selected}
              disabled={needsVision && !m.vision}
              onClick={() => {
                onSelect(m.id);
                close();
              }}
            >
              <span className="wm-models__text">
                <span>{m.id}</span>
                <small>
                  {needsVision && !m.vision
                    ? 'Cannot see the screen'
                    : [m.size && `${m.size} parameters`, m.default && 'default'].filter(Boolean).join(' · ')}
                </small>
              </span>
              {m.vision && <Eye size={15} aria-label="Can see images" />}
              {m.id === selected && <Check size={16} aria-hidden="true" />}
            </button>
          ))}
          {shown.length === 0 && <p className="wm-muted">No model matches.</p>}
        </div>
      )}
    </Popover>
  );
}
