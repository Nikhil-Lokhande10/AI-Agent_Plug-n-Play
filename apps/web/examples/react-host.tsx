import { createElement, useEffect, useRef } from 'react';
import { registerWingmanWidget, type WingmanWidgetElement } from '../src/widget.js';

export interface ReactHostExampleProps {
  coreOrigin: string;
  assertionEndpoint?: string;
}

registerWingmanWidget();

export function ReactHostExample({ coreOrigin, assertionEndpoint = '/api/wingman/assertion' }: ReactHostExampleProps) {
  const widgetRef = useRef<WingmanWidgetElement | null>(null);

  useEffect(() => {
    const el = widgetRef.current;
    if (!el) return;
    const onReady = () => {
      void el.refreshAssertionFromEndpoint(assertionEndpoint);
    };
    el.addEventListener('wingman-ready', onReady);
    return () => el.removeEventListener('wingman-ready', onReady);
  }, [assertionEndpoint]);

  return createElement('wingman-widget', {
    ref: widgetRef,
    'core-origin': coreOrigin,
    'assertion-endpoint': assertionEndpoint,
    height: '640px',
    title: 'Wingman Assistant',
  });
}
