import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReactHostExample } from '../examples/react-host.js';
import {
  buildWidgetIframeUrl,
  normalizeCoreOrigin,
  registerWingmanWidget,
  type WingmanWidgetElement,
} from '../src/widget.js';

afterEach(() => cleanup());

describe('T3.12 Embeddable <wingman-widget>', () => {
  it('validates core-origin and rejects non-http(s) schemes', () => {
    expect(normalizeCoreOrigin('https://wingman.example.com/sub/path')).toBe('https://wingman.example.com');
    expect(normalizeCoreOrigin('javascript:alert(1)')).toBeNull();
    expect(buildWidgetIframeUrl('http://127.0.0.1:3000', 'https://app.example.com', 'conv-1')).toBe(
      'http://127.0.0.1:3000/?embed=1&parentOrigin=https%3A%2F%2Fapp.example.com&c=conv-1',
    );
  });

  it('mounts core-origin iframe, ignores untrusted origins, and hands over assertion with strict targetOrigin', () => {
    registerWingmanWidget();
    const el = document.createElement('wingman-widget') as WingmanWidgetElement;
    el.setAttribute('core-origin', 'https://wingman.example.com');
    document.body.append(el);

    const iframe = el.shadowRoot?.querySelector('iframe');
    expect(iframe).toBeTruthy();
    expect(iframe?.src).toContain('https://wingman.example.com/?embed=1');

    const postMessageSpy = vi.fn();
    Object.defineProperty(iframe, 'contentWindow', {
      value: { postMessage: postMessageSpy },
      configurable: true,
    });

    const readyListener = vi.fn();
    el.addEventListener('wingman-ready', readyListener);

    // Spoofed origin must be ignored
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://evil.example.net',
        source: iframe?.contentWindow as Window,
        data: { type: 'wingman:widget-ready' },
      }),
    );
    expect(readyListener).not.toHaveBeenCalled();

    // Queue assertion, then simulate genuine wingman:widget-ready from core origin
    el.setAssertion('jwt-assertion-token');
    expect(postMessageSpy).toHaveBeenCalledWith(
      { type: 'wingman:session-assertion', assertion: 'jwt-assertion-token' },
      'https://wingman.example.com',
    );

    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://wingman.example.com',
        source: iframe?.contentWindow as Window,
        data: { type: 'wingman:widget-ready' },
      }),
    );
    expect(readyListener).toHaveBeenCalledTimes(1);
    el.remove();
  });

  it('works inside the sample React host component', () => {
    const { container } = render(<ReactHostExample coreOrigin="https://wingman.example.com" />);
    const widget = container.querySelector('wingman-widget') as WingmanWidgetElement | null;
    expect(widget).toBeTruthy();
    expect(widget?.shadowRoot?.querySelector('iframe')?.src).toContain('https://wingman.example.com/?embed=1');
  });
});
