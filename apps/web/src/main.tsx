import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

export function AppPlaceholder() {
  return <main>Wingman</main>;
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <AppPlaceholder />
    </StrictMode>,
  );
}
