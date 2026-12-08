import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ChatApp } from '../src/App.js';
import { createRuntimeClient } from '../src/api.js';
import { createMockRuntimeState, createRuntimeMockHandlers } from '../src/mocks/runtime-mock.js';

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (typeof Element !== 'undefined' && !Element.prototype.scrollTo) {
  Element.prototype.scrollTo = () => {};
}

let mockState = createMockRuntimeState();
const server = setupServer(...createRuntimeMockHandlers(mockState));

beforeAll(() => server.listen());
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  mockState = createMockRuntimeState();
  server.resetHandlers(...createRuntimeMockHandlers(mockState));
});
afterAll(() => server.close());

describe('T3.06–T3.08 Chat web app (assistant-ui + runtime API v1)', () => {
  it('loads starter questions, conversations, search, rename, soft-delete, and reloads history from URL', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/?c=01938a6e-4c2a-7d10-8a00-000000000001');

    const client = createRuntimeClient({ baseUrl: 'http://localhost' });
    render(<ChatApp client={client} />);

    // Reloads conversation detail after refresh (?c=...)
    expect(await screen.findByText(/Highest: Store 1/)).toBeTruthy();
    expect(screen.getByText('Which store did you mean?')).toBeTruthy();

    // Search conversations in sidebar
    const searchInput = screen.getByRole('searchbox', { name: 'Search conversations' });
    await user.type(searchInput, 'Revenue');
    await waitFor(() => {
      expect(screen.queryByText('New conversation')).toBeNull();
    });
    await user.clear(searchInput);
    expect(await screen.findByText('New conversation')).toBeTruthy();

    // Rename conversation
    await user.click(screen.getByRole('button', { name: 'Rename Revenue by store last month' }));
    const renameBox = screen.getByRole('textbox', { name: 'Rename Revenue by store last month' });
    await user.clear(renameBox);
    await user.type(renameBox, 'Q4 Store Summary');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Q4 Store Summary' })).toBeTruthy();

    // Soft-delete active conversation -> returns to empty starter screen
    await user.click(screen.getByRole('button', { name: 'Delete Q4 Store Summary' }));
    expect(await screen.findByText('Ask a question about your data')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Revenue by store last month' })).toBeTruthy();
  });

  it('streams SSE steps & blocks, supports clarification clicks, edit-and-resend, regenerate, and feedback', async () => {
    const user = userEvent.setup();
    const client = createRuntimeClient({ baseUrl: 'http://localhost' });
    render(<ChatApp client={client} />);

    // Click a starter chip
    const starter = await screen.findByRole('button', { name: 'Revenue this quarter compared with last quarter' });
    await user.click(starter);

    // Compare stream renders text + KPI with delta
    expect(await screen.findByText('+4.2% vs Sep 2026')).toBeTruthy();

    // Give thumbs-down feedback with a comment (T3.08)
    await user.click(await screen.findByRole('button', { name: 'Add comment' }));
    await user.type(screen.getByRole('textbox', { name: 'Feedback comment' }), 'Include store breakdown too');
    await user.click(screen.getByRole('button', { name: 'Save feedback' }));
    await waitFor(() => {
      const stored = mockState.runs.get('01938a6e-5000-7c00-9000-000000000013');
      expect(stored?.feedback).toEqual({ rating: 'down', comment: 'Include store breakdown too' });
    });

    // Regenerate sends replacesRunId = latest finished runId
    await user.click(screen.getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => {
      expect(mockState.lastSentMessage?.replacesRunId).toBe('01938a6e-5000-7c00-9000-000000000013');
    });

    // Edit & resend replaces the latest turn with a general question (T3.09 badge)
    await user.click(await screen.findByRole('button', { name: 'Edit & resend' }));
    const editInput = screen.getByLabelText('Edit question');
    await user.clear(editInput);
    await user.type(editInput, 'What does CAGR mean?');
    await user.click(screen.getByRole('button', { name: 'Send edited question' }));

    expect(await screen.findByText('General answer — not from your data')).toBeTruthy();
    expect(screen.getByText('CAGR stands for Compound Annual Growth Rate.')).toBeTruthy();

    // Clarification flow: ask "which store?" -> click option "Store 1"
    const composer = screen.getByRole('textbox', { name: 'Ask a question' });
    await user.type(composer, 'Which store had more orders?');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    const optBtn = await screen.findByRole('button', { name: 'Store 1' });
    await user.click(optBtn);
    await waitFor(() => {
      expect(mockState.lastSentMessage?.text).toBe('Store 1');
    });
  });

  it('cancels an active stream within 2 s via Stop button and recovers dropped streams via GET /runs/:runId', async () => {
    const user = userEvent.setup();
    mockState.streamDelayMs = 80;
    const client = createRuntimeClient({ baseUrl: 'http://localhost' });
    render(<ChatApp client={client} pollIntervalMs={20} />);

    const starter = await screen.findByRole('button', { name: 'Revenue by store last month' });
    const t0 = performance.now();
    await user.click(starter);

    const stopBtn = await screen.findByRole('button', { name: 'Stop current run' });
    await user.click(stopBtn);

    expect(await screen.findByText('Stopped by user')).toBeTruthy();
    expect(performance.now() - t0).toBeLessThan(2000);

    // Now test dropped SSE stream recovery via GET /runs/:runId
    mockState.streamDelayMs = 5;
    mockState.dropNextStream = true;
    const composer = screen.getByRole('textbox', { name: 'Ask a question' });
    await user.type(composer, 'Revenue this quarter compared with last quarter');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('+4.2% vs Sep 2026')).toBeTruthy();
  });

  it('renders T4.02 confirmation cards (approve/deny) and T4.04 Connections dialog, and passes axe-core a11y checks', async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const client = createRuntimeClient({ baseUrl: 'http://localhost' });
    const { container } = render(<ChatApp client={client} />);

    await screen.findByText('Ask a question about your data');

    // Automated axe-core accessibility check in light theme
    const lightAxe = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(lightAxe.violations).toEqual([]);

    // Switch to dark theme and verify attribute + axe check
    await user.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    const darkAxe = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(darkAxe.violations).toEqual([]);

    // Trigger a write confirmation card and approve it
    const composer = screen.getByRole('textbox', { name: 'Ask a question' });
    await user.type(composer, 'Send an email with weekly numbers');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText(/Send an email from the user's mailbox/)).toBeTruthy();
    expect(screen.getByText('Weekly numbers')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Email sent to ops@example.com.')).toBeTruthy();

    // Open Connections dialog, connect Microsoft 365, disconnect Google Workspace
    await user.click(screen.getByRole('button', { name: 'Connections' }));
    expect(await screen.findByText('Microsoft 365')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(openSpy).toHaveBeenCalledWith('https://auth.example.test/oauth/m365', '_blank', 'noopener,noreferrer');
    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => {
      expect(mockState.connections.find((c) => c.id === 'google')?.connected).toBe(false);
    });

    openSpy.mockRestore();
  });
});
