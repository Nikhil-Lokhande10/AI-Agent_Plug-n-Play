// Wingman dev playground (§16.4). Plain ES2022, no framework. Server data is only ever
// rendered via textContent / createElement — never innerHTML.

const $ = (id) => document.getElementById(id);
const ui = {
  tenant: $('tenant'),
  user: $('user'),
  newConv: $('new-conv'),
  convLabel: $('conv-label'),
  form: $('ask-form'),
  question: $('question'),
  ask: $('ask'),
  chips: $('chips'),
  transcript: $('transcript'),
  runStatus: $('run-status'),
  runDetails: $('run-details'),
};
const state = { conversationId: null, running: false, creating: null };
const datasets = new Map(); // datasetId -> { columns, rows }; tables arrive before charts

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function devHeaders(extra = {}) {
  return {
    'X-Dev-Tenant': ui.tenant.value,
    'X-Dev-User': ui.user.value.trim() || 'dev1',
    'content-type': 'application/json',
    ...extra,
  };
}

async function readProblem(res) {
  try {
    const body = await res.json();
    return {
      title: body.title || res.statusText,
      code: body.code || `HTTP_${res.status}`,
      detail: body.detail,
      status: res.status,
    };
  } catch {
    return { title: res.statusText || 'Request failed', code: `HTTP_${res.status}`, status: res.status };
  }
}

class ProblemError extends Error {
  constructor(problem) {
    super(problem.title);
    this.problem = problem;
  }
}

// ---------- conversations ----------

function resetConversation() {
  state.conversationId = null;
  ui.convLabel.textContent = 'no conversation';
}

async function createConversation() {
  if (state.creating) return state.creating;
  state.creating = (async () => {
    const res = await fetch('/runtime/v1/conversations', { method: 'POST', headers: devHeaders(), body: '{}' });
    if (!res.ok) throw new ProblemError(await readProblem(res));
    const { conversationId } = await res.json();
    state.conversationId = conversationId;
    ui.convLabel.textContent = `${ui.tenant.value} / ${ui.user.value.trim() || 'dev1'} / ${conversationId}`;
    ui.transcript.append(el('div', 'divider', `New conversation ${conversationId} (${ui.tenant.value})`));
    return conversationId;
  })();
  try {
    return await state.creating;
  } finally {
    state.creating = null;
  }
}

async function startNewConversation() {
  if (state.running) return;
  resetConversation();
  try {
    await createConversation();
  } catch (err) {
    const box = el('div', 'turn');
    box.append(problemNotice(toProblem(err)));
    ui.transcript.append(box);
  }
}

function toProblem(err) {
  if (err instanceof ProblemError) return err.problem;
  return { title: 'Network error', code: 'NETWORK_ERROR', detail: err?.message || String(err) };
}

// ---------- asking ----------

function setRunning(running) {
  state.running = running;
  ui.ask.disabled = running;
  ui.question.disabled = running;
  ui.newConv.disabled = running;
  ui.tenant.disabled = running;
  for (const b of document.querySelectorAll('[data-run-lock]')) b.disabled = running;
  if (!running) ui.question.focus();
}

async function ask(text) {
  text = text.trim();
  if (state.running || !text) return;
  setRunning(true);
  const turn = el('div', 'turn');
  turn.append(el('div', 'question', text));
  ui.transcript.append(turn);
  turn.scrollIntoView({ block: 'end', behavior: 'smooth' });
  showRunStatus('running', 'running…');
  ui.runDetails.replaceChildren();
  let finished = false;
  try {
    const conversationId = state.conversationId || (await createConversation());
    const res = await fetch(`/runtime/v1/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: 'POST',
      headers: devHeaders({ Accept: 'text/event-stream' }),
      body: JSON.stringify({ text }),
    });
    if (!res.ok) throw new ProblemError(await readProblem(res));
    if (!(res.headers.get('content-type') || '').includes('text/event-stream') || !res.body) {
      throw new ProblemError({
        title: 'Expected an event stream',
        code: 'BAD_RESPONSE',
        detail: res.headers.get('content-type') || 'no content-type',
      });
    }
    await readSse(res.body, (evt) => {
      if (handleEvent(evt, turn)) finished = true;
    });
    if (!finished) {
      addBlock(
        turn,
        problemNotice({ title: 'Stream ended without run.completed or run.failed', code: 'STREAM_ENDED' }),
      );
      showRunStatus('failed', 'stream ended');
    }
  } catch (err) {
    addBlock(turn, problemNotice(toProblem(err)));
    showRunStatus('failed', 'failed');
  } finally {
    setRunning(false);
  }
}

// ---------- SSE ----------

async function readSse(body, onEvent) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const drain = (final) => {
    buffer = buffer.replace(/\r\n?/g, '\n');
    const frames = buffer.split('\n\n');
    buffer = final ? '' : frames.pop();
    for (const frame of frames) {
      const evt = parseFrame(frame);
      if (evt) onEvent(evt);
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    drain(false);
  }
  buffer += decoder.decode();
  drain(true);
}

function parseFrame(raw) {
  let event = 'message';
  let id = null;
  const data = [];
  for (const line of raw.split('\n')) {
    if (!line || line.startsWith(':')) continue; // blank or comment (keep-alive)
    const i = line.indexOf(':');
    const field = i === -1 ? line : line.slice(0, i);
    let value = i === -1 ? '' : line.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
    else if (field === 'id') id = value;
  }
  if (!data.length) return null;
  try {
    return { id, event, data: JSON.parse(data.join('\n')) };
  } catch {
    return { id, event: 'parse.error', data: { raw: data.join('\n') } };
  }
}

// Returns true when the event terminates the run.
function handleEvent({ event, data }, turn) {
  switch (event) {
    case 'run.started':
      showRunStatus('running', 'running…');
      setDetails([
        ['runId', data.runId],
        ['conversation', data.conversationId],
      ]);
      return false;
    case 'block':
      addBlock(turn, renderBlock(data.block));
      return false;
    case 'run.completed': {
      const t = data.timings || {};
      const l = data.llm || {};
      showRunStatus('', data.outcome || 'completed');
      setDetails([
        ['runId', data.runId],
        ['outcome', data.outcome],
        ['planMs', t.planMs],
        ['queryMs', t.queryMs],
        ['totalMs', t.totalMs],
        ['provider', l.provider],
        ['model', l.model],
        ['LLM calls', l.calls],
        ['input tokens', l.inputTokens],
        ['output tokens', l.outputTokens],
      ]);
      addBlock(turn, el('div', 'note', `${data.outcome} · ${t.totalMs ?? '?'} ms · ${l.calls ?? 0} LLM call(s)`));
      return true;
    }
    case 'run.failed':
      showRunStatus('failed', 'failed');
      setDetails([
        ['runId', data.runId],
        ['code', data.problem?.code],
        ['status', data.problem?.status],
      ]);
      addBlock(turn, problemNotice(data.problem || {}));
      return true;
    case 'parse.error':
      addBlock(turn, problemNotice({ title: 'Could not parse SSE data', code: 'PARSE_ERROR', detail: data.raw }));
      return false;
    default:
      return false;
  }
}

function showRunStatus(cls, text) {
  ui.runStatus.className = cls;
  ui.runStatus.textContent = text;
}

function setDetails(pairs) {
  ui.runDetails.replaceChildren();
  for (const [k, v] of pairs) ui.runDetails.append(el('dt', null, k), el('dd', null, v ?? '—'));
}

function addBlock(turn, node) {
  const wrap = el('div', 'block');
  wrap.append(node);
  turn.append(wrap);
  turn.scrollIntoView({ block: 'end', behavior: 'smooth' });
}

// ---------- block renderers ----------

const formatters = new Map();
function formatNumber(value, decimals) {
  const key = decimals ?? 'auto';
  if (!formatters.has(key)) {
    formatters.set(
      key,
      new Intl.NumberFormat('en-IN', { maximumFractionDigits: decimals ?? 2, minimumFractionDigits: decimals ?? 0 }),
    );
  }
  return formatters.get(key).format(value);
}

function problemNotice(problem) {
  const box = el('div', 'notice error');
  box.append(el('strong', null, problem.title || 'Error'));
  if (problem.code) box.append(el('span', 'code', problem.code));
  if (problem.detail) box.append(el('div', null, problem.detail));
  return box;
}

function renderBlock(block) {
  switch (block?.type) {
    case 'text':
      return el('p', null, block.text);
    case 'kpi': {
      const box = el('div', 'kpi');
      box.append(el('div', 'kpi-value', block.formatted), el('div', 'kpi-label', block.label));
      return box;
    }
    case 'table':
      return renderTable(block);
    case 'chart':
      return renderChart(block);
    case 'sql':
      return renderSql(block);
    case 'provenance': {
      const box = el('div', 'provenance');
      const metrics = (block.metrics || []).join(', ');
      box.append(
        el(
          'div',
          null,
          `As of ${block.asOf} · source ${block.source} · semantic layer ${block.semanticLayerVersion}${metrics ? ` · metrics: ${metrics}` : ''}`,
        ),
      );
      for (const n of block.notes || []) box.append(el('div', null, n));
      return box;
    }
    case 'clarification': {
      const box = el('div', 'clarification');
      box.append(el('div', null, block.question));
      const opts = el('div', 'options');
      for (const option of block.options || []) {
        const b = el('button', null, option);
        b.type = 'button';
        b.dataset.runLock = '';
        b.disabled = state.running;
        b.addEventListener('click', () => ask(option));
        opts.append(b);
      }
      box.append(opts);
      return box;
    }
    case 'refusal':
      return el('div', 'notice refusal', block.reason);
    case 'error':
      return problemNotice(block.problem || {});
    default: {
      const box = el('div', 'note', `Unknown block type: ${block?.type}`);
      box.append(el('pre', null, JSON.stringify(block, null, 2)));
      return box;
    }
  }
}

function renderTable(block) {
  const columns = block.columns || [];
  const rows = block.rows || [];
  datasets.set(block.datasetId, { columns, rows });
  const box = el('div', 'table-wrap');
  const table = el('table');
  const headRow = el('tr');
  const isNum = columns.map((c) => c.dataType === 'number');
  columns.forEach((c, i) => {
    headRow.append(el('th', isNum[i] ? 'num' : null, c.unit != null ? `${c.label} (${c.unit})` : c.label));
  });
  const thead = el('thead');
  thead.append(headRow);
  table.append(thead);
  const tbody = el('tbody');
  for (const row of rows) {
    const tr = el('tr');
    columns.forEach((c, i) => {
      const v = row[i];
      const numeric = typeof v === 'number';
      tr.append(
        el(
          'td',
          numeric || isNum[i] ? 'num' : null,
          v === null || v === undefined ? '—' : numeric ? formatNumber(v, c.decimals) : v,
        ),
      );
    });
    tbody.append(tr);
  }
  table.append(tbody);
  box.append(table);
  const shown = rows.length;
  const total = block.rowCount ?? shown;
  box.append(
    el('div', 'note', block.truncated ? `Showing ${shown} of ${total} rows (truncated).` : `${total} row(s).`),
  );
  return box;
}

function renderChart(block) {
  const box = el('div', 'chart');
  const ds = datasets.get(block.datasetId);
  if (!ds) {
    box.append(el('div', 'note', `Chart skipped: no table for dataset ${block.datasetId}.`));
    return box;
  }
  if (typeof window.vegaEmbed !== 'function') {
    box.append(el('div', 'note', 'Chart skipped: vega-embed is not loaded.'));
    return box;
  }
  const values = ds.rows.map((row) => Object.fromEntries(ds.columns.map((c, i) => [c.key, row[i]])));
  const spec = structuredClone(block.spec);
  spec.data = { values };
  const interpreter = window.vegaInterpreter?.expressionInterpreter;
  const opts = interpreter
    ? { actions: false, renderer: 'svg', ast: true, expr: interpreter }
    : { actions: false, renderer: 'svg' };
  // Wait until the node is attached so width: 'container' can measure it.
  requestAnimationFrame(() => {
    window.vegaEmbed(box, spec, opts).catch((err) => {
      box.replaceChildren(
        problemNotice({
          title: 'Chart failed to render',
          code: interpreter ? 'CHART_ERROR' : 'CHART_NO_INTERPRETER',
          detail: `${err?.message || err}${interpreter ? '' : ' (vegaInterpreter global missing; CSP blocks eval)'}`,
        }),
      );
    });
  });
  return box;
}

function renderSql(block) {
  const box = el('details', 'sql');
  box.open = true;
  box.append(el('summary', null, `SQL (${block.dialect})`), el('pre', null, block.sql));
  if (block.params?.length) {
    const list = el('ul', 'params');
    for (const p of block.params)
      list.append(el('li', null, `$${p.position} = ${p.value}${p.note ? ` (${p.note})` : ''}`));
    box.append(list);
  }
  if (block.explanation) box.append(el('p', 'note', block.explanation));
  return box;
}

// ---------- wiring ----------

ui.form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = ui.question.value;
  if (!text.trim() || state.running) return;
  ui.question.value = '';
  ask(text);
});
ui.chips.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && !b.disabled) ask(b.textContent);
});
ui.newConv.addEventListener('click', startNewConversation);
ui.tenant.addEventListener('change', () => {
  datasets.clear();
  startNewConversation();
});
ui.user.addEventListener('change', resetConversation);
ui.question.focus();
