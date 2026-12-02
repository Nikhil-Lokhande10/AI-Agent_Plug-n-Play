// Block renderers for the dev playground (loaded after playground.js; shares its globals `el`, `ui`, `state`, and `datasets`).
// Server data only ever goes through textContent / createElement, never innerHTML.

const formatters = new Map();
function formatNumber(value, decimals) {
  const locale = state.locale || undefined;
  const key = `${locale ?? 'default'}:${decimals ?? 'auto'}`;
  if (!formatters.has(key)) {
    formatters.set(
      key,
      new Intl.NumberFormat(locale, { maximumFractionDigits: decimals ?? 2, minimumFractionDigits: decimals ?? 0 }),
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
      if (block.delta) {
        const d = block.delta;
        const chg =
          d.change === null
            ? 'n/a'
            : `${d.change > 0 ? '+' : ''}${formatNumber(d.change, 1)}${d.changeKind === 'points' ? ' pp' : '%'}`;
        box.append(el('div', 'note', `${chg} vs ${d.previousLabel}`));
      }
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
      const labeled =
        c.valueLabels && v !== null && v !== undefined && Object.hasOwn(c.valueLabels, String(v))
          ? c.valueLabels[String(v)]
          : null;
      const numeric = labeled === null && typeof v === 'number';
      tr.append(
        el(
          'td',
          numeric || (labeled === null && isNum[i]) ? 'num' : null,
          v === null || v === undefined ? '—' : labeled !== null ? labeled : numeric ? formatNumber(v, c.decimals) : v,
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
  selectTenant(ui.tenant.value);
  datasets.clear();
  startNewConversation();
});
ui.user.addEventListener('change', resetConversation);
ui.question.focus();
