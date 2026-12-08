import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ConsoleApp } from '../src/App.js';
import { createAdminClient } from '../src/api.js';
import { createAdminMockHandlers, createMockAdminState } from '../src/mocks/admin-mock.js';

let mockState = createMockAdminState();
const server = setupServer(...createAdminMockHandlers(mockState));

beforeAll(() => server.listen());
afterEach(() => {
  cleanup();
  mockState = createMockAdminState();
  server.resetHandlers(...createAdminMockHandlers(mockState));
});
afterAll(() => server.close());

describe('T3.13 Admin Console UI', () => {
  it('loads pending plans & feedback, approves a plan, switches sections, and passes axe-core a11y checks', async () => {
    const user = userEvent.setup();
    const client = createAdminClient({ baseUrl: 'http://localhost' });
    const { container } = render(<ConsoleApp client={client} />);

    expect(await screen.findByText('Revenue by store last month')).toBeTruthy();
    expect(screen.getByText('Break down by store too')).toBeTruthy();

    const axeRes = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(axeRes.violations).toEqual([]);

    // Approve pending plan -> queue clears and status filter "Approved" shows it
    await user.click(screen.getByRole('button', { name: 'Approve plan' }));
    expect(await screen.findByText('No pending plans in the queue.')).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('Filter plans by status'), 'approved');
    expect(await screen.findByText('Revenue by store last month')).toBeTruthy();

    // Packs tab with configSchema form
    await user.click(screen.getByRole('tab', { name: 'Packs' }));
    expect(screen.getByText('SQL Analytics')).toBeTruthy();
    const maxRowsInput = screen.getByLabelText('Row cap per query') as HTMLInputElement;
    expect(maxRowsInput.value).toBe('1000');

    // Semantic Layers, Traces, Eval Reports, and live /health
    await user.click(screen.getByRole('tab', { name: 'Semantic Layers' }));
    expect(screen.getByText('demo-ops')).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: 'Traces & Audit' }));
    expect(screen.getByText('run.finished')).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: 'Eval Reports' }));
    expect(screen.getByText('90.4%')).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: 'Health' }));
    expect(await screen.findByText('Overall Status')).toBeTruthy();
    expect(screen.getByText('reachable')).toBeTruthy();
  });

  it('shows 403 FORBIDDEN alert when caller lacks admin role', async () => {
    const client = createAdminClient({
      baseUrl: 'http://localhost',
      initialAuth: { devRoles: 'member' },
    });
    render(<ConsoleApp client={client} />);

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('403 FORBIDDEN');
    });
  });
});
