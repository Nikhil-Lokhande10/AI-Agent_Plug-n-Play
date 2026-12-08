export const WIDGET_TAG = 'wingman-widget';

export type WidgetMessageFromFrame =
  | { type: 'wingman:widget-ready' }
  | { type: 'wingman:session-ready' }
  | { type: 'wingman:session-error' };

export type WidgetMessageToFrame = {
  type: 'wingman:session-assertion';
  assertion: string;
};

export function normalizeCoreOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildWidgetIframeUrl(
  coreOrigin: string,
  parentOrigin: string,
  conversationId?: string | null,
): string | null {
  const origin = normalizeCoreOrigin(coreOrigin);
  if (!origin) return null;
  const u = new URL(origin);
  u.searchParams.set('embed', '1');
  u.searchParams.set('parentOrigin', parentOrigin);
  if (conversationId) u.searchParams.set('c', conversationId);
  return u.toString();
}

const BaseHtmlElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined' ? HTMLElement : (class {} as typeof HTMLElement);

/**
 * `<wingman-widget>` Custom Element (T3.12).
 * Wraps the Wingman chat app in an isolated iframe on the core origin and hands over
 * short-lived host assertions over `postMessage` with strict origin checks.
 */
export class WingmanWidgetElement extends BaseHtmlElement {
  static get observedAttributes(): string[] {
    return ['core-origin', 'conversation-id', 'height', 'title', 'assertion-endpoint'];
  }

  private iframe: HTMLIFrameElement | null = null;
  private pendingAssertion: string | null = null;
  private boundOnMessage: ((event: MessageEvent) => void) | null = null;

  connectedCallback(): void {
    if (!this.shadowRoot) {
      this.attachShadow({ mode: 'open' });
    }
    this.renderFrame();
    if (!this.boundOnMessage) {
      this.boundOnMessage = (event: MessageEvent) => this.handleWindowMessage(event);
      window.addEventListener('message', this.boundOnMessage);
    }
  }

  disconnectedCallback(): void {
    if (this.boundOnMessage) {
      window.removeEventListener('message', this.boundOnMessage);
      this.boundOnMessage = null;
    }
  }

  attributeChangedCallback(): void {
    if (this.isConnected) this.renderFrame();
  }

  /** Delivers a freshly minted single-use assertion JWT to the iframe (targetOrigin = coreOrigin). */
  setAssertion(assertion: string): boolean {
    this.pendingAssertion = assertion;
    return this.flushAssertion();
  }

  /** Fetches an assertion from a host identity-bridge endpoint and sends it into the iframe. */
  async refreshAssertionFromEndpoint(endpoint: string): Promise<boolean> {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { assertion?: unknown };
    if (typeof data.assertion !== 'string' || data.assertion.length === 0) return false;
    return this.setAssertion(data.assertion);
  }

  private expectedCoreOrigin(): string | null {
    const raw = this.getAttribute('core-origin') ?? '';
    return normalizeCoreOrigin(raw);
  }

  private flushAssertion(): boolean {
    const targetOrigin = this.expectedCoreOrigin();
    const assertion = this.pendingAssertion;
    if (!targetOrigin || !assertion || !this.iframe?.contentWindow) return false;
    const payload: WidgetMessageToFrame = {
      type: 'wingman:session-assertion',
      assertion,
    };
    this.iframe.contentWindow.postMessage(payload, targetOrigin);
    this.pendingAssertion = null;
    return true;
  }

  private handleWindowMessage(event: MessageEvent): void {
    const expectedOrigin = this.expectedCoreOrigin();
    if (!expectedOrigin || event.origin !== expectedOrigin) return;
    if (!this.iframe?.contentWindow || event.source !== this.iframe.contentWindow) return;
    const data = event.data as Partial<WidgetMessageFromFrame> | null;
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;

    if (data.type === 'wingman:widget-ready') {
      if (this.pendingAssertion) {
        this.flushAssertion();
      } else {
        const endpoint = this.getAttribute('assertion-endpoint');
        if (endpoint) void this.refreshAssertionFromEndpoint(endpoint);
      }
      this.dispatchEvent(new CustomEvent('wingman-ready', { bubbles: true, composed: true }));
    } else if (data.type === 'wingman:session-ready') {
      this.dispatchEvent(new CustomEvent('wingman-session-ready', { bubbles: true, composed: true }));
    } else if (data.type === 'wingman:session-error') {
      this.dispatchEvent(new CustomEvent('wingman-session-error', { bubbles: true, composed: true }));
    }
  }

  private renderFrame(): void {
    const shadow = this.shadowRoot;
    if (!shadow) return;
    const coreOrigin = this.getAttribute('core-origin') ?? '';
    const height = this.getAttribute('height') ?? '640px';
    const title = this.getAttribute('title') ?? 'Wingman Assistant';
    const convId = this.getAttribute('conversation-id');
    const src = buildWidgetIframeUrl(coreOrigin, window.location.origin, convId);

    shadow.replaceChildren();

    if (!src) {
      const msg = document.createElement('p');
      msg.textContent = 'Wingman widget configuration error: valid http(s) core-origin required.';
      shadow.append(msg);
      this.iframe = null;
      return;
    }

    const frame = document.createElement('iframe');
    frame.src = src;
    frame.title = title;
    frame.style.width = '100%';
    frame.style.height = height;
    frame.style.border = '1px solid #cbd5e1';
    frame.style.borderRadius = '12px';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
    this.iframe = frame;
    shadow.append(frame);
  }
}

export function registerWingmanWidget(tagName = WIDGET_TAG): typeof WingmanWidgetElement {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, WingmanWidgetElement);
  }
  return WingmanWidgetElement;
}
