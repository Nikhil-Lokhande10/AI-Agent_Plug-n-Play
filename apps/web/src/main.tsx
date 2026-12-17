import 'maplibre-gl/dist/maplibre-gl.css';
import '@fontsource-variable/geist/wght.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatApp } from './App.js';

const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
const embedMode = params?.get('embed') === '1';
const allowedParentOrigin = params?.get('parentOrigin') ?? null;
const tileStyleUrl = (import.meta.env?.VITE_WINGMAN_MAP_STYLE_URL as string | undefined) ?? null;

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ChatApp embedMode={embedMode} allowedParentOrigin={allowedParentOrigin} tileStyleUrl={tileStyleUrl} />
    </StrictMode>,
  );
}
