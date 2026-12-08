import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

export function ConsolePlaceholder() {
  return <main>Wingman Admin Console</main>;
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ConsolePlaceholder />
    </StrictMode>,
  );
}
