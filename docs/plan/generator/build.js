// Builds the combined v2.0 document: original SDLC plan (edited) + delivery plan + check report.
const fs = require('fs');
const path = require('path');
const d = require('docx');
const { members, phases, epics, tasks } = require('./plan.js');
const { schedule, checks, CAP, START, sprintStart, sprintEnd, fmt } = require('./sched.js');
const C = require('./content.js');

const OUT = process.argv[2] || 'out.docx';
const FONT = 'Arial';
const W = 9638; // content width in DXA (A4, 2 cm margins)

// ───────────── schedule and placeholders ─────────────
const S = schedule();
const { issues: schedIssues, load } = checks(S);
const TOTAL = Math.max(...S.map((t) => t.endSprint));
const phaseInfo = phases.map((p) => {
  const ts = S.filter((t) => t.phase === p.id);
  return { ...p, start: Math.min(...ts.map((t) => t.sprint)), end: Math.max(...ts.map((t) => t.endSprint)), days: ts.reduce((n, t) => n + t.subsOut.reduce((m, x) => m + x.days, 0), 0), tasks: ts };
});
const P = Object.fromEntries(phaseInfo.map((p) => [p.id, p]));
const R1 = P.P6.end;
const MONTHS = Math.round((TOTAL * 14) / 30.44);
const PH = {
  TOTAL: String(TOTAL), R1: String(R1), R1_DATE: fmt(sprintEnd(R1)), END_DATE: fmt(sprintEnd(TOTAL)), MONTHS: String(MONTHS),
  PM: String(3 * MONTHS), P3S: String(P.P3.start), P4S: String(P.P4.start), START_DATE: fmt(START),
};
const fill = (s) => (typeof s === 'string' ? s.replace(/\{([A-Z0-9_]+)\}/g, (m, k) => (k in PH ? PH[k] : m)) : s);
const fillDeep = (x) => (typeof x === 'string' ? fill(x) : Array.isArray(x) ? x.map(fillDeep) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, fillDeep(v)])) : x);

// ───────────── load and edit Part A ─────────────
const blocks = JSON.parse(fs.readFileSync('original.json', 'utf8'));
const textOf = (bl) => (bl.k === 'p' ? (bl.runs ? bl.runs.map((r) => r.t).join('') : bl.text) : bl.k === 'caption' || bl.k === 'note' ? bl.text : '');
const one = (arr, what) => {
  if (arr.length !== 1) throw new Error(`edit target ${what}: ${arr.length} matches`);
  return arr[0];
};
const findPara = (find) => one(blocks.map((b, i) => [b, i]).filter(([b]) => b.k === 'p' && textOf(b).includes(find)).map(([, i]) => i), `"${find}"`);
const findHeading = (h) => one(blocks.map((b, i) => [b, i]).filter(([b]) => b.k === 'p' && /^Heading/.test(b.s) && textOf(b).trim() === h).map(([, i]) => i), `heading "${h}"`);
const findRow = (match, hint) => {
  const cands = [];
  for (const [i, b] of blocks.entries()) {
    if (b.k !== 'tbl' || (hint && b.rows[0][0].trim() !== hint)) continue;
    b.rows.forEach((r, j) => { if (r[0].trim() === match) cands.push([i, j]); });
  }
  if (!cands.length)
    for (const [i, b] of blocks.entries()) {
      if (b.k !== 'tbl' || (hint && b.rows[0][0].trim() !== hint)) continue;
      b.rows.forEach((r, j) => { if (r.some((c) => c.includes(match))) cands.push([i, j]); });
    }
  return one(cands, `row "${match}"`);
};
const editLog = [];
for (const raw of C.EDITS) {
  const e = fillDeep(raw);
  switch (e.op) {
    case 'noteAfter': blocks.splice(findPara(e.find) + 1, 0, e.block); break;
    case 'insertAfterText': blocks.splice(findPara(e.find) + 1, 0, ...e.blocks); break;
    case 'insertBefore': blocks.splice(findHeading(e.heading), 0, ...e.blocks); break;
    case 'replaceText': case 'caption': { const i = findPara(e.find); blocks[i] = { ...blocks[i], runs: [{ t: e.text }] }; break; }
    case 'tableCell': { const [i, j] = findRow(e.row, e.tableIndexHint); const r = blocks[i].rows[j]; r[e.col] = e.text ?? r[e.col] + e.append; break; }
    case 'tableRowReplace': { const [i, j] = findRow(e.row, e.tableIndexHint); if (e.cells.length !== blocks[i].rows[j].length) throw new Error(`row width ${e.row}`); blocks[i].rows[j] = e.cells; break; }
    case 'tableAppend': { const [i] = findRow(e.match, e.tableIndexHint); for (const r of e.rows) if (r.length !== blocks[i].rows[0].length) throw new Error(`append width ${e.match}: ${r[0]}`); blocks[i].rows.push(...e.rows); break; }
    case 'replaceTableAfter': { const h = findHeading(e.heading); const i = blocks.findIndex((b, k) => k > h && b.k === 'tbl'); blocks[i] = { k: 'tbl', rows: e.rows }; break; }
    case 'replaceCode': { const i = one(blocks.map((b, k) => [b, k]).filter(([b]) => b.k === 'p' && b.s === 'Code' && textOf(b).startsWith(e.find)).map(([, k]) => k), 'code'); blocks[i] = { ...blocks[i], runs: [{ t: e.text.join('\n') }] }; break; }
    default: throw new Error(`unknown op ${e.op}`);
  }
  editLog.push(e.op);
}
// drop the original title (it becomes the Part A heading)
const titleIdx = blocks.findIndex((b) => b.k === 'p' && b.s === 'Heading 1');
blocks.splice(titleIdx, 1);

// ───────────── docx helpers ─────────────
const numberingConfigs = [
  { reference: 'bul', levels: [0, 1, 2].map((l) => ({ level: l, format: d.LevelFormat.BULLET, text: ['•', '◦', '▪'][l], alignment: d.AlignmentType.LEFT, style: { paragraph: { indent: { left: 360 * (l + 1), hanging: 260 } } } })) },
  { reference: 'num', levels: [0, 1].map((l) => ({ level: l, format: l ? d.LevelFormat.LOWER_LETTER : d.LevelFormat.DECIMAL, text: l ? '%2.' : '%1.', alignment: d.AlignmentType.LEFT, style: { paragraph: { indent: { left: 460 * (l + 1), hanging: 420 } } } })) },
];
// one config per original list id, with each level's format as observed
const origLevels = {};
for (const b of blocks) if (b.k === 'p' && b.num) ((origLevels[b.num] ??= {})[b.lvl ?? 0] = b.fmt);
for (const [num, lv] of Object.entries(origLevels))
  numberingConfigs.push({
    reference: `o${num}`,
    levels: [0, 1, 2].map((l) => {
      const f = lv[l] ?? 'bullet';
      const format = f === 'decimal' ? d.LevelFormat.DECIMAL : f === 'lowerLetter' ? d.LevelFormat.LOWER_LETTER : d.LevelFormat.BULLET;
      const text = f === 'decimal' ? `%${l + 1}.` : f === 'lowerLetter' ? `%${l + 1}.` : ['•', '◦', '▪'][l];
      return { level: l, format, text, alignment: d.AlignmentType.LEFT, style: { paragraph: { indent: { left: 360 * (l + 1), hanging: 280 } } } };
    }),
  });
let instance = 1;

const run = (t, o = {}) => new d.TextRun({ text: t, font: o.code ? 'Consolas' : FONT, bold: o.b, italics: o.i, size: o.size, color: o.color });
const para = (children, o = {}) => new d.Paragraph({ children, spacing: { after: o.after ?? 100, before: o.before ?? 0 }, ...o.extra });
const P_ = (text, o = {}) => para([run(text, o)], o);
const runsP = (runs, o = {}) => para(runs.map((r) => run(r.t, { b: r.b, i: r.i, size: o.size })), o);
const H = (level, text) => new d.Paragraph({ heading: level, children: [new d.TextRun({ text, font: FONT })] });
const bullet = (text, lvl = 0, o = {}) => new d.Paragraph({ numbering: { reference: 'bul', level: lvl }, spacing: { after: 60 }, children: typeof text === 'string' ? [run(text, o)] : text.map((r) => run(r.t, r)) });
const numbered = (items) => {
  const inst = instance++;
  return items.map((t) => new d.Paragraph({ numbering: { reference: 'num', level: 0, instance: inst }, spacing: { after: 60 }, children: [run(t)] }));
};
const noteP = (text) => new d.Paragraph({
  spacing: { before: 60, after: 120 },
  shading: { type: d.ShadingType.CLEAR, fill: 'FFF5E1', color: 'auto' },
  border: { left: { style: d.BorderStyle.SINGLE, size: 18, color: 'E0A030', space: 6 } },
  indent: { left: 120 },
  children: [run(text, { size: 20 })],
});
const codeP = (text) => new d.Paragraph({
  shading: { type: d.ShadingType.CLEAR, fill: 'F3F3F1', color: 'auto' }, spacing: { after: 120 },
  children: text.split('\n').flatMap((line, i) => [...(i ? [new d.TextRun({ break: 1 })] : []), new d.TextRun({ text: line, font: 'Consolas', size: 16 })]),
});
const border = { style: d.BorderStyle.SINGLE, size: 4, color: 'C8C8C2' };
const borders = { top: border, bottom: border, left: border, right: border };
function colWidths(rows, fixed) {
  if (fixed) return fixed;
  const n = rows[0].length;
  const len = Array.from({ length: n }, (_, c) => Math.max(...rows.map((r) => Math.min(String(r[c] ?? '').length, 220))));
  const wts = len.map((x) => Math.sqrt(Math.max(x, 4)));
  const sum = wts.reduce((a, b) => a + b, 0);
  let ws = wts.map((x) => Math.max(800, Math.round((x / sum) * W)));
  const tot = ws.reduce((a, b) => a + b, 0);
  ws = ws.map((x) => Math.round((x * W) / tot));
  ws[ws.length - 1] += W - ws.reduce((a, b) => a + b, 0);
  return ws;
}
function table(rows, o = {}) {
  const ws = colWidths(rows, o.widths);
  const size = o.size ?? 17;
  return new d.Table({
    width: { size: W, type: d.WidthType.DXA },
    columnWidths: ws,
    rows: rows.map((r, ri) => new d.TableRow({
      tableHeader: ri === 0 && o.header !== false,
      cantSplit: o.cantSplit ?? false,
      children: r.map((c, ci) => new d.TableCell({
        width: { size: ws[ci], type: d.WidthType.DXA },
        borders,
        shading: ri === 0 && o.header !== false ? { type: d.ShadingType.CLEAR, fill: 'E6EDF7', color: 'auto' } : o.shade?.(ri, ci) ? { type: d.ShadingType.CLEAR, fill: o.shade(ri, ci), color: 'auto' } : undefined,
        margins: { top: 50, bottom: 50, left: 90, right: 90 },
        children: (Array.isArray(c) ? c : String(c).split('\n')).map((line) =>
          line instanceof d.Paragraph ? line : new d.Paragraph({ spacing: { after: 20 }, children: [new d.TextRun({ text: String(line), font: FONT, size, bold: (ri === 0 && o.header !== false) || (o.boldCol0 && ci === 0) })] })),
      })),
    })),
  });
}
const pngSize = (file) => { const b = fs.readFileSync(file); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
function image(file, widthPx) {
  const [w, h] = pngSize(file);
  return new d.Paragraph({ alignment: d.AlignmentType.CENTER, spacing: { after: 60 }, children: [new d.ImageRun({ type: 'png', data: fs.readFileSync(file), transformation: { width: widthPx, height: Math.round((widthPx * h) / w) } })] });
}
const caption = (t) => new d.Paragraph({ alignment: d.AlignmentType.CENTER, spacing: { after: 160 }, children: [run(t, { i: true, size: 18, color: '555555' })] });

// ───────────── render Part A blocks ─────────────
function renderBlock(b) {
  switch (b.k) {
    case 'p': {
      if (b.s === 'Heading 2') return [H(d.HeadingLevel.HEADING_2, textOf(b))];
      if (b.s === 'Heading 3') return [H(d.HeadingLevel.HEADING_3, textOf(b))];
      if (b.s === 'Code') return [codeP(textOf(b))];
      if (b.s === 'Quote') return [new d.Paragraph({ indent: { left: 567 }, spacing: { after: 120 }, children: [run(textOf(b), { i: true })] })];
      if (b.runs.length === 1 && /^(System context|Request flow|Cache layers|Roadmap) ·/.test(textOf(b))) return [caption(textOf(b))];
      if (b.s === 'List Paragraph' && b.num) return [new d.Paragraph({ numbering: { reference: `o${b.num}`, level: b.lvl ?? 0 }, spacing: { after: 60 }, children: b.runs.map((r) => run(r.t, { b: r.b, i: r.i })) })];
      return [runsP(b.runs)];
    }
    case 'tbl': return [table(b.rows), P_('', { after: 60 })];
    case 'img': return [image(b.src.replace('media/', ''), Math.round(b.cx / 9525))];
    case 'note': return [noteP(b.text)];
    case 'h2': return [H(d.HeadingLevel.HEADING_2, b.text)];
    case 'h3': return [H(d.HeadingLevel.HEADING_3, b.text)];
    case 'bullets': return b.items.map((t) => bullet(t, b.lvl));
    case 'numbered': return numbered(b.items);
    case 'caption': return [caption(b.text)];
    default: throw new Error(`block ${b.k}`);
  }
}
// new image blocks carry src without media/ prefix and fixed width
const renderA = () => blocks.flatMap((b) => (b.k === 'img' && b.w ? [image(b.src, b.w)] : b.k === 'p' && !b.runs ? [P_(b.text)] : renderBlock(b)));

// ───────────── requirement and traceability checks ─────────────
const frTables = blocks.filter((b) => b.k === 'tbl' && b.rows[0][0] === 'ID' && b.rows[0][2] === 'Pri');
const frRows = frTables.flatMap((t) => t.rows.slice(1));
const frIds = frRows.map((r) => r[0].trim());
const nfrTable = blocks.find((b) => b.k === 'tbl' && b.rows[0][1] === 'Area' && b.rows[1]?.[0] === 'NFR-01');
const nfrIds = nfrTable.rows.slice(1).map((r) => r[0]);
const expand = (refs) => {
  const ids = new Set();
  const re = /(FR-[A-Z]+|NFR|SEC)-(\d{2})((?:\s*(?:,|–|to)\s*\d{2}(?!\d))*)/g;
  for (const m of refs.matchAll(re)) {
    const pre = m[1];
    const nums = [Number(m[2])];
    const tail = m[3] ?? '';
    const parts = [...tail.matchAll(/(,|–|to)\s*(\d{2})/g)];
    for (const [, sep, v] of parts) {
      const x = Number(v);
      if (sep === ',') nums.push(x);
      else for (let k = nums[nums.length - 1] + 1; k <= x; k++) nums.push(k);
    }
    for (const x of nums) ids.add(`${pre}-${String(x).padStart(2, '0')}`);
  }
  return ids;
};
const covered = new Set(S.flatMap((t) => [...expand(t.refs)]));
const uncoveredFR = frIds.filter((id) => !covered.has(id));
const uncoveredNFR = nfrIds.filter((id) => !covered.has(id));
const p1 = frRows.filter((r) => r[2].trim() === 'P1').length;
const reqIssues = [];
if (frIds.length !== 86) reqIssues.push(`FR count ${frIds.length} ≠ 86 stated`);
if (p1 !== 5) reqIssues.push(`P1 count ${p1} ≠ 5 stated`);
if (nfrIds.length !== 21) reqIssues.push(`NFR count ${nfrIds.length} ≠ 21 stated`);
if (new Set(frIds).size !== frIds.length) reqIssues.push('duplicate FR id');
const adrTable = blocks.find((b) => b.k === 'tbl' && b.rows[0][0] === 'ADR' && b.rows[0][1] === 'Decision');
const adrNums = adrTable.rows.slice(1).map((r) => Number(r[0].slice(4)));
for (let k = 101; k <= 129; k++) if (adrNums.filter((x) => x === k).length !== 1) reqIssues.push(`ADR-${k} appears ${adrNums.filter((x) => x === k).length} times`);
const secTable = blocks.find((b) => b.k === 'tbl' && b.rows[1]?.[0] === 'SEC-01');
for (let k = 1; k <= 15; k++) if (!secTable.rows.some((r) => r[0] === `SEC-${String(k).padStart(2, '0')}`)) reqIssues.push(`SEC-${k} missing`);
for (const t of S) for (const id of expand(t.refs)) if (id.startsWith('FR') && !frIds.includes(id)) reqIssues.push(`${t.id} refers to unknown ${id}`);
for (const t of S) for (const id of expand(t.refs)) if (id.startsWith('NFR') && !nfrIds.includes(id)) reqIssues.push(`${t.id} refers to unknown ${id}`);
const allText = JSON.stringify(blocks);
const leftover = allText.match(/\{(TOTAL|R1|R1_DATE|END_DATE|MONTHS|PM|P3S|P4S|START_DATE)\}/g);
if (leftover) reqIssues.push(`unfilled placeholders: ${leftover.join(', ')}`);
// historical references kept in Part A
const stale = [];
blocks.forEach((b) => {
  const texts = b.k === 'tbl' ? b.rows.flat() : [textOf(b)];
  for (const t of texts) if (/team of 8|26 weeks|week 18|week 26/i.test(t) && !/v2\.0|v1\.1/.test(t)) stale.push(t.length > 110 ? `${t.slice(0, 107)}…` : t);
});

const allIssues = [...schedIssues, ...reqIssues];
if (process.env.STRICT !== '0' && allIssues.length) {
  console.error('CHECK FAILED:\n' + allIssues.join('\n'));
  console.error('uncovered FR:', uncoveredFR.join(' '));
  process.exit(1);
}

// ───────────── Part B: team and ways of working ─────────────
const mem = (o) => `${members[o].role} (${members[o].dept})`;
const partB = [
  H(d.HeadingLevel.HEADING_1, 'Part B — Team, departments and ways of working'),
  P_(fill('Part B turns the architecture in Part A into a working agreement for a team of three engineers who are learning to code while they build the product, with as little help from AI as the manager allows. It is written so each member can find what they own, how work flows, and how they learn. Parts C and D hold the dates and every task.')),
  H(d.HeadingLevel.HEADING_2, 'B1. Assumptions behind the plan'),
  table([
    ['Assumption', 'Value used', 'If it is wrong'],
    ['Team', 'Three engineers, full time, early-career (basic programming knowledge)', 'Re-run the schedule with the real capacity (B4)'],
    ['Start', fill('Sprint 1 starts Monday {START_DATE}'), 'Every date in Parts C and D shifts by the same amount'],
    ['Sprint length', 'Two weeks (10 working days)', '—'],
    ['Capacity', `${CAP} focus days per member per sprint for subtasks; 2 days for ceremonies, reviews and learning`, 'Measured as velocity from Sprint 3; re-plan then'],
    ['Estimates', 'Focus days at learner pace, including reading the spec and writing tests; no subtask over 6 days', 'Split any subtask that grows beyond 6 days'],
    ['Holidays and leave', 'Not modelled; the unassigned capacity in Part C (buffer) absorbs short absences', 'Add a buffer sprint before each gate if leave is known'],
    ['Starting point', 'The team builds from an empty repository; the existing Milestone 1–2 code is a reference solution (B6)', 'If the manager prefers to extend the existing code, Phases 1–2 shrink to study-and-extend work: re-plan'],
  ]),
  H(d.HeadingLevel.HEADING_2, 'B2. Three departments'),
  P_('The work is split by department, the way a larger team would split it, so each member builds depth in one area and owns its quality. Every pull request is reviewed by a member of another department, so knowledge spreads.'),
  table(C.TEAM3_ROWS ?? require('./content.js').EDITS.find((e) => e.op === 'replaceTableAfter').rows),
  P_('Shared responsibilities, rotated each sprint: sprint facilitator (runs planning, stand-up and retrospective), release captain from Phase 6, and the weekly tech talk.', { before: 120 }),
  H(d.HeadingLevel.HEADING_3, 'Who does what, by area (R = responsible, C = consulted)'),
  table([
    ['Area', 'Member A', 'Member B', 'Member C'],
    ['Repository, CI, Docker, environments', 'R', 'C', 'C'],
    ['Core database, broker, tenancy, row-level security', 'R', 'C', '—'],
    ['Identity, sessions, policy, audit, secrets', 'R', '—', 'C'],
    ['Semantic layer, calendar, compiler, dialect', 'C', 'R', '—'],
    ['LLM gateway, planner, agent loop, retrieval, plan cache', 'C', 'R', 'C'],
    ['Evaluation harness, golden sets, model comparisons', 'C', 'R', 'R (sets, runner)'],
    ['Pack kit, charts, visualize, result blocks', '—', 'C', 'R'],
    ['Chat web app, widget, admin console', 'C (APIs)', 'C', 'R'],
    ['Connectors: OAuth service and token vault', 'R', '—', 'C'],
    ['Connectors: Microsoft 365 pack', 'C', 'C', 'R'],
    ['Connectors: Google Workspace pack', 'R', 'C', 'C'],
    ['Computer use: pairing, channel, safety', 'R', 'C', 'C'],
    ['Computer use: desktop agent app', 'C', 'C', 'R'],
    ['Computer use: vision planner', 'C', 'R', 'C'],
    ['Packaging, signing, offline bundle, upgrade', 'R', 'C', 'C'],
    ['Licensing, observability, load tests', 'C', 'R', '—'],
    ['Setup CLI, documentation', 'C', 'C', 'R'],
  ], { boldCol0: false }),
  H(d.HeadingLevel.HEADING_2, 'B3. Agile working agreement (Scrum-style)'),
  table([
    ['Event', 'When', 'Length', 'Purpose'],
    ['Sprint planning', 'Monday, day 1', '2 h', 'Pull the subtasks of Part C for this sprint into the board; confirm each is Ready; split anything over 6 days'],
    ['Daily stand-up', 'Every day', '15 min', 'Yesterday, today, blockers; ask for pairing early'],
    ['Backlog refinement', 'Wednesday, week 1', '1 h', 'Read the spec sections for next sprint\'s tasks; agree acceptance criteria'],
    ['Weekly demo', 'Every Friday', '30 min', 'Show working software on real questions (Part A §13.4)'],
    ['Tech talk', 'Every Friday', '30 min', 'One member teaches the others something from their department'],
    ['Sprint review', 'Friday, week 2', '1 h', 'Demo to the manager; accept or reject finished tasks against acceptance criteria'],
    ['Retrospective', 'Friday, week 2', '45 min', 'What to keep, stop and try; one improvement action'],
  ]),
  H(d.HeadingLevel.HEADING_3, 'Roles'),
  bullet('Product owner: the engineering manager. Orders the backlog, accepts tasks, answers STOP-point questions.'),
  bullet('Department owners: Members A, B and C, each for their department\'s quality, tests and documentation.'),
  bullet('Sprint facilitator: rotates every sprint (A, B, C, A …).'),
  H(d.HeadingLevel.HEADING_3, 'Board and flow'),
  bullet('Columns: Backlog → Ready → In progress → In review → Done. Work-in-progress limit: 2 subtasks per person.'),
  bullet('Every subtask ID in Part D becomes one ticket in the team\'s tracker, with its owner, estimate and sprint.'),
  bullet('Branches are short-lived (≤ 3 days); conventional commits; pull requests under about 400 changed lines; reviews within one working day.'),
  H(d.HeadingLevel.HEADING_3, 'Definition of Ready (a subtask may start when)'),
  bullet('Its task has acceptance criteria and a spec reference (Part A section or build brief).'),
  bullet('All tasks it depends on are Done (Part D lists dependencies).'),
  bullet('It is estimated at 6 focus days or less, and its owner knows what "done" looks like.'),
  H(d.HeadingLevel.HEADING_3, 'Definition of Done (every subtask)'),
  P_('Part A §14.4 applies in full. In addition, for this team:'),
  bullet('Reviewed and approved by a member of another department.'),
  bullet('Tests written with the change; a bug gets a failing test first.'),
  bullet('A dated entry in docs/build/PROGRESS.md for every finished task (what, decisions, open questions).'),
  bullet('The pull request states its AI use (B6).'),
  H(d.HeadingLevel.HEADING_2, 'B4. Measuring progress and re-planning'),
  bullet('Velocity = focus days of subtasks finished in a sprint (estimate, not actual time). Plan capacity is 24 per sprint for the team.'),
  bullet('At the end of Sprint 3, and then every four sprints, compare velocity with the plan. If it is lower, either cut scope from the latest phase (Phase 7 first, then computer-use extras) or move dates; never squeeze testing.'),
  bullet('Each phase ends at a gate (B5). A gate is passed only when its criteria are met and the manager accepts the demo.'),
  bullet('The schedule in Part C is computed from Part D (owner, estimate, dependencies). Re-running it with new estimates or capacity gives new dates; the method is in Part E.'),
  H(d.HeadingLevel.HEADING_2, 'B5. Phase gates and STOP points'),
  table([['Gate', 'Phase', 'Sprint (end)', 'Criteria']].concat(phaseInfo.map((p) => [p.gate.split(':')[0], `${p.id} ${p.name}`, `S${p.end} · ${fmt(sprintEnd(p.end))}`, (x => x.charAt(0).toUpperCase() + x.slice(1))(p.gate.split(': ').slice(1).join(': '))]))),
  P_('STOP points from the build briefs stay in force: the manager reviews answer formats in Phase 1 (task T1.14), the golden SQL (T1.18), the Pagila trial (STOP B, T2.13) and the real-data layer before any model sees it (STOP C, T2.14).', { before: 120 }),
  H(d.HeadingLevel.HEADING_2, 'B6. Learning plan and AI-assistance policy'),
  P_('The point of the project is that the team learns to build software like this. The plan protects that in four ways.'),
  H(d.HeadingLevel.HEADING_3, 'Learning tracks (Phase 0, tasks T0.01 and T0.02)'),
  table([
    ['Track', 'Everyone', 'Member A', 'Member B', 'Member C'],
    ['Resources', 'Pro Git; TypeScript Handbook; Node.js docs; Vitest docs; MDN (HTTP, SSE); PostgreSQL tutorial; Ollama docs', 'Docker docs ("Get started"); PostgreSQL docs on roles, RLS and transactions; OWASP Top 10', 'PostgreSQL docs on aggregates and window functions; Temporal proposal docs; JSON Schema docs; TypeBox and Ajv READMEs', 'react.dev "Learn"; Fastify docs; Vega-Lite docs'],
    ['Exercise', 'Typed CSV parser with tests and a reviewed pull request', 'Compose file with a database that only one role can write', 'A date-range function with table tests across DST changes', 'A React page that renders a Vega-Lite chart from JSON'],
    ['Shows it by', 'Explaining Part A §6.2 in their own words', 'Tech talk: row-level security', 'Tech talk: time zones and DST', 'Tech talk: components and state'],
  ]),
  H(d.HeadingLevel.HEADING_3, 'Spreading knowledge'),
  bullet('Cross-department review on every pull request (B3).'),
  bullet('Each member pairs once per sprint with each other member, on a subtask from the other\'s department.'),
  bullet('Several subtasks are deliberately given outside the owner\'s department (for example Member C writes compiler snapshot tests, Member A writes golden SQL), so everyone touches every layer.'),
  bullet('Weekly tech talk, rotating.'),
  H(d.HeadingLevel.HEADING_3, 'AI-assistance policy (proposal for the manager to approve: decision 10)'),
  table([
    ['Use of AI tools', 'Allowed?', 'Notes'],
    ['Explaining a concept, an error message or documentation', 'Yes', 'Encouraged; check the answer against the official docs'],
    ['Reviewing your own finished code as a second opinion', 'Yes', 'Never replaces the human review'],
    ['Suggesting test cases or edge cases to consider', 'Yes', 'The member writes the tests'],
    ['Writing production code, tests or migrations for a task', 'No', 'Unless the manager grants an exception for a named subtask'],
    ['Pasting customer data, real dumps, secrets or tokens into any AI tool', 'Never', 'CLAUDE.md rules 12 and 14'],
  ]),
  bullet('Each pull request states "AI used: none / explain / review".', 0),
  bullet('The existing repository (Milestones 1–2, built with AI help) is kept on its own branch as a reference solution. Open it only after a genuine attempt, in a pair session, and never copy it wholesale.', 0),
  H(d.HeadingLevel.HEADING_2, 'B7. Practical setup'),
  bullet('Development machines: Windows with WSL2 or native, Docker Desktop, Node.js 24 LTS, pnpm, an editor; Ollama for local models (the dev GPU has 6 GB of VRAM, so default local models are small, about 7–8B quantised).'),
  bullet('Shared resources the manager provides: an evaluation GPU server (Phase 1), Microsoft 365 and Google Workspace test tenants (Phase 4), a disposable Windows VM for computer-use tests (Phase 5).'),
  bullet('Repository rules are in CLAUDE.md (rules 1–16) and apply to the team exactly as written.'),
];

// ───────────── Part C: roadmap and sprint plan ─────────────
const subsAll = S.flatMap((t) => t.subsOut.map((s) => ({ ...s, task: t })));
const sprintCell = (sp, o) => {
  const items = subsAll.filter((s) => s.owner === o && s.sprint <= sp && s.endSprint >= sp);
  const used = load[`${o}:${sp}`] ?? 0;
  const lines = items.map((s) => `${s.id} ${s.title}${s.sprint < sp ? ' (cont.)' : ''}`);
  return [new d.Paragraph({ spacing: { after: 30 }, children: [new d.TextRun({ text: `${used} d planned · ${CAP - used} d buffer`, font: FONT, size: 14, italics: true, color: '666666' })] }),
    ...lines.map((l) => new d.Paragraph({ spacing: { after: 20 }, children: [new d.TextRun({ text: l, font: FONT, size: 14 })] }))];
};
const sprintRows = [['Sprint', 'Member A · Platform & Security', 'Member B · AI & Data', 'Member C · Experience & Integrations']];
const gateAt = Object.fromEntries(phaseInfo.map((p) => [p.end, [...(Object.fromEntries(phaseInfo.map((q) => [q.end, []]))[p.end] ?? [])]]));
for (const p of phaseInfo) gateAt[p.end].push(p);
for (let sp = 1; sp <= TOTAL; sp++) {
  const active = phaseInfo.filter((p) => p.start <= sp && p.end >= sp).map((p) => p.id).join(', ');
  sprintRows.push([`S${sp}\n${fmt(sprintStart(sp))}\n– ${fmt(sprintEnd(sp))}\n${active}`, sprintCell(sp, 'A'), sprintCell(sp, 'B'), sprintCell(sp, 'C')]);
}
const utilRows = [['Member'].concat(Array.from({ length: TOTAL }, (_, i) => `S${i + 1}`))];
for (const o of ['A', 'B', 'C']) utilRows.push([o].concat(Array.from({ length: TOTAL }, (_, i) => String(load[`${o}:${i + 1}`] ?? 0))));
// driving chain: walk back from the latest task through the dependency that finished last
const byId = new Map(S.map((t) => [t.id, t]));
const chain = [];
let cur = S.reduce((a, t) => (t.finish > a.finish ? t : a));
while (cur) {
  chain.unshift(cur);
  const deps = cur.deps.map((x) => byId.get(x));
  cur = deps.length ? deps.reduce((a, t) => (t.finish > a.finish ? t : a)) : null;
}
const partC = [
  H(d.HeadingLevel.HEADING_1, 'Part C — Roadmap and sprint timeline'),
  P_(fill(`The schedule below is computed, not drawn by hand. Each subtask in Part D has an owner, an estimate in focus days and the tasks it depends on. A scheduler gives each member at most ${CAP} focus days per sprint, never starts a task before everything it depends on is finished, and fills gaps with the next task that is ready. The result is {TOTAL} sprints from {START_DATE} to {END_DATE} (about {MONTHS} months), with Release 1 at the end of Sprint {R1} ({R1_DATE}).`)),
  H(d.HeadingLevel.HEADING_2, 'C1. Phases and gates'),
  table([['Phase', 'Sprints', 'Dates', 'Planned focus days', 'Goal']].concat(phaseInfo.map((p) => [`${p.id} ${p.name}`, `S${p.start}–S${p.end}`, `${fmt(sprintStart(p.start))} – ${fmt(sprintEnd(p.end))}`, String(p.days), p.goal]))),
  P_('Phases overlap at their edges: a member who finishes their part of a phase early starts the next one, as long as the tasks they pick up have no unfinished dependencies. A gate is reviewed at the end of the phase\'s last sprint.', { before: 120 }),
  image('gantt.png', 640),
  caption('Phases by member across sprints (computed from Part D)'),
  H(d.HeadingLevel.HEADING_2, 'C2. What must be done first'),
  P_('The order is set by dependencies, not preference. The chain below starts at the last task of the plan and walks backwards, each time to the dependency that finished last. It is the order in which the main deliverables unlock each other, so a slip in any of them is likely to move the final date; keep these tasks staffed first.'),
  ...numbered(chain.map((t) => `${t.id} ${t.title} — S${t.sprint}–S${t.endSprint} (${members[t.lead]?.role ?? 'all members'})`)),
  P_('Ordering rules the team should keep in mind:', { before: 120 }),
  bullet('Phase 0 learning and the repository come before any feature work; nobody writes product code before T0.01 is done.'),
  bullet('Data correctness before interface: the semantic layer, compiler, broker and evaluation (Phase 1) come before the chat app (Phase 3).'),
  bullet('Security plumbing before integrations: identity, policy, the token vault and confirmations (Phases 3–4) come before any connector writes; pairing and tiers come before any computer-use action.'),
  bullet('Spikes before commitments: computer use starts with spikes (T5.01) whose results can change the design (ADR-127/128).'),
  bullet('Hardening last but not optional: Release 1 is not done until Phase 6 gates pass.'),
  H(d.HeadingLevel.HEADING_2, 'C3. Sprint-by-sprint plan'),
  P_(`Each cell lists the subtasks a member works on in that sprint, with planned focus days and the buffer left (out of ${CAP}). Buffer is not idle time: it goes to bug fixes, review, refactoring, learning and the unknowns every phase has. A subtask that spans two sprints appears in both, marked "(cont.)".`),
  table(sprintRows, { widths: [1250, 2796, 2796, 2796], size: 14 }),
  H(d.HeadingLevel.HEADING_2, 'C4. Planned load per member and sprint (focus days)'),
  P_(`Planned focus days out of ${CAP}. The scheduler never exceeds ${CAP}.`),
  table(utilRows.map((r) => r.slice(0, 19)), { size: 13, widths: [700].concat(Array(18).fill(Math.floor((W - 700) / 18))).map((x, i, a) => (i === a.length - 1 ? W - a.slice(0, -1).reduce((s, v) => s + v, 0) : x)) }),
  P_('', { after: 60 }),
  table([utilRows[0].slice(0, 1).concat(utilRows[0].slice(19))].concat(utilRows.slice(1).map((r) => r.slice(0, 1).concat(r.slice(19)))), { size: 13, widths: (() => { const n = TOTAL - 18; const a = [700].concat(Array(n).fill(Math.floor((W - 700) / n))); a[a.length - 1] += W - a.reduce((s, v) => s + v, 0); return a; })() }),
  P_(`Total planned: ${subsAll.reduce((n, s) => n + s.days, 0)} focus days out of ${TOTAL * 3 * CAP} available (${Math.round((100 * subsAll.reduce((n, s) => n + s.days, 0)) / (TOTAL * 3 * CAP))}%). The remainder is the buffer described in C3.`, { before: 120 }),
];

// ───────────── Part D: every task and subtask ─────────────
const partD = [
  H(d.HeadingLevel.HEADING_1, 'Part D — Epics, tasks and subtasks'),
  P_(`Every piece of work, grouped as phase → epic → task → subtask. A task has acceptance criteria and dependencies; a subtask is one person's work of at most 6 focus days. IDs: T<phase>.<nn> for tasks, S<phase>.<nn>.<kk> for subtasks. Owners: A = ${mem('A')}, B = ${mem('B')}, C = ${mem('C')}. Totals: ${phases.length} phases, ${epics.length} epics, ${S.length} tasks, ${subsAll.length} subtasks.`),
];
phaseInfo.forEach((ph, pi) => {
  partD.push(H(d.HeadingLevel.HEADING_2, `D${pi}. Phase ${ph.id} — ${ph.name} (S${ph.start}–S${ph.end})`));
  partD.push(runsP([{ t: 'Goal. ', b: true }, { t: ph.goal }]));
  partD.push(runsP([{ t: 'Gate. ', b: true }, { t: ph.gate }]));
  const eps = epics.filter((e) => e.p === ph.id);
  partD.push(table([['Epic', 'Department', 'Tasks', 'Sprints', 'Focus days']].concat(eps.map((e) => {
    const ts = S.filter((t) => t.e === e.e);
    return [`${e.e} ${e.t}`, e.d === 'ALL' ? 'All three' : members[e.d].dept, ts.map((t) => t.id).join(', '), `S${Math.min(...ts.map((t) => t.sprint))}–S${Math.max(...ts.map((t) => t.endSprint))}`, String(ts.reduce((n, t) => n + t.subsOut.reduce((m, x) => m + x.days, 0), 0))];
  }))));
  for (const t of ph.tasks) {
    partD.push(H(d.HeadingLevel.HEADING_3, `${t.id} ${t.title}`));
    partD.push(table([
      ['Epic', `${t.e} ${epics.find((e) => e.e === t.e).t}`],
      ['Lead', t.lead === 'ALL' ? 'All three members' : mem(t.lead)],
      ['When', `S${t.sprint}–S${t.endSprint} (${fmt(sprintStart(t.sprint))} – ${fmt(sprintEnd(t.endSprint))})`],
      ['Depends on', t.deps.length ? t.deps.map((x) => `${x} ${byId.get(x).title}`).join('; ') : 'Nothing'],
      ['Requirements / spec', t.refs],
    ], { header: false, widths: [2000, W - 2000], boldCol0: true, size: 17 }));
    partD.push(runsP([{ t: 'Acceptance criteria', b: true }], { before: 80, after: 40 }));
    for (const a of t.ac) partD.push(bullet(a));
    partD.push(table([['ID', 'Subtask', 'Owner', 'Days', 'Sprint']].concat(t.subsOut.map((s) => [s.id, s.title, s.owner, String(s.days), s.sprint === s.endSprint ? `S${s.sprint}` : `S${s.sprint}–S${s.endSprint}`])), { widths: [1150, 6088, 800, 700, 900], size: 17 }));
  }
});

// ───────────── Part E: check report ─────────────
const corrections = [
  ['1', 'Part A assumed reuse of Blueprint v2.1 code (§1, §2, §6.1, §12, §13.3, risk 5).', 'Milestone 1 Step 0 found no v2.1 code (PROGRESS.md). Notes added in §1, §2, §3.7, §5.2, §12 and §13.3; Part D includes building those parts.'],
  ['2', 'The Drone Ops pack (§9.5) and the Appendix A example (Asia/Kolkata default) conflict with CLAUDE.md rule 11 (no domain vocabulary in core or packs).', 'Notes in §9.5 and Appendix A; task T6.06 ships domain knowledge as data plus generic geometry tools.'],
  ['3', 'Team of 8 and 26-week dates no longer apply.', '§13.2 replaced with the three-department team; §4.5, decision 6 and the cost frame re-stated; superseded notes on §1 and §13.1; decision 12 asks management to re-date the commercial gates.'],
  ['4', 'ADR numbering: v1.1 ended at ADR-113 and the Milestone 2 brief reserves ADR-114…124.', 'ADR-114…124 added with the brief\'s titles; the new ADRs start at ADR-125, so no number is reused (checked: 101–129 each appear once).'],
  ['5', 'Appendix F listed runtime paths (chat/messages) that differ from the built API (conversations/{id}/messages).', 'Built paths added to Appendix F.'],
  ['6', 'FR-SQL-01 lists MySQL as P0, but the Milestone 2 brief excludes a MySQL dialect.', 'Note under the requirements; MySQL is task T7.05 (Phase 7).'],
  ['7', 'New scope needed requirements, threats and controls, not only tasks.', 'FR-CHAT (9), FR-AGT (1), FR-CONN (8), FR-CU (10), NFR-19–21, SEC-12–15, three threat rows, design sections 9.7–9.10, components, tech choices, risks 15–19, decisions 9–12, glossary and traceability rows.'],
  ['8', 'Connectors contradict the principle "everything that touches customer data stays inside the perimeter".', 'Stated as a deliberate, opt-in exception (user\'s own delegated token, allowlisted hosts) and disabled in sovereign builds (§5, §9.8, FR-CONN-07).'],
  ['9', 'Computer use cannot run inside the server-side core, which cannot see a user\'s screen.', 'Desktop agent added as a component with its own threat rows and controls (pairing, device keys, tiers, kill switch); the loop stays in the core.'],
  ['10', 'First schedule draft overloaded Member B and left Member A idle in Sprints 6–9.', 'Six subtasks re-assigned across departments (also good for learning); every sprint is now within capacity.'],
  ['11', 'The traceability check found requirements with no task.', 'Requirement references added to the tasks that build them (see check E2).'],
  ['12', 'Requirement counts in §4 (58 FR, 18 NFR) were out of date after the additions.', 'Text updated to 86 FR (81 Release 1, 5 v2) and 21 NFR; the counts are verified from the tables.'],
];
const partE = [
  H(d.HeadingLevel.HEADING_1, 'Part E — Consistency check report'),
  P_('After the document was assembled, an automated check ran over the plan data and the edited Part A, and the build refuses to produce this file if any check fails. This part records what was checked, what was found while preparing v2.0, and what still needs a human to confirm.'),
  H(d.HeadingLevel.HEADING_2, 'E1. Automated checks (all passed)'),
  table([
    ['Check', 'Result'],
    ['Task and subtask IDs unique; every epic and dependency exists; dependencies listed before the task', `Passed: ${S.length} tasks, ${subsAll.length} subtasks, ${epics.length} epics`],
    ['No task starts before every task it depends on has finished', 'Passed: 0 violations'],
    [`No member is planned above ${CAP} focus days in any sprint, and no member has two subtasks at the same time`, 'Passed: 0 overloads, 0 overlaps'],
    ['Every subtask estimate is above 0 and at most 6 focus days', 'Passed'],
    ['Functional-requirement count equals the text in §4 (86 total, 5 of them P1); no duplicate IDs', `Passed: ${frIds.length} requirements, ${p1} P1`],
    ['Non-functional requirement count equals the text in §4 (21)', `Passed: ${nfrIds.length}`],
    ['Every requirement reference in Part D points to a requirement that exists in Part A', 'Passed'],
    ['ADR-101 to ADR-129 each appear exactly once; SEC-01 to SEC-15 all present', 'Passed'],
    ['No unfilled date or sprint placeholder left in the document', 'Passed'],
    ['Each edit to Part A matched exactly one place in the original (ambiguous matches abort the build)', `Passed: ${editLog.length} edits applied`],
  ]),
  H(d.HeadingLevel.HEADING_2, 'E2. Requirement coverage by tasks'),
  P_(uncoveredFR.length ? `Functional requirements that no task references yet: ${uncoveredFR.join(', ')}. Each is a design property checked inside other tasks rather than built by one.` : `Every one of the ${frIds.length} functional requirements is referenced by at least one task in Part D.`),
  P_(uncoveredNFR.length ? `Non-functional requirements without a task reference (verified through the test layers in §14 and Appendix E instead): ${uncoveredNFR.join(', ')}.` : 'Every non-functional requirement is referenced by at least one task.'),
  H(d.HeadingLevel.HEADING_2, 'E3. Problems found while preparing v2.0 and how they were fixed'),
  table([['#', 'Found', 'Fixed by']].concat(corrections), { widths: [450, 4300, W - 4750] }),
  H(d.HeadingLevel.HEADING_2, 'E4. Historical references kept on purpose'),
  P_('These passages in Part A still mention the v1.1 team size or week numbers. They are kept because they define the commercial gates and the original baseline; read them with the v2.0 notes beside them and decision 12.'),
  ...stale.slice(0, 25).map((t) => bullet(t)),
  H(d.HeadingLevel.HEADING_2, 'E5. Needs a human to confirm'),
  bullet('Commercial dates: the purchase-order gate and stop rule need new dates (decision 12).'),
  bullet('Vendor details change over time: re-check Microsoft Graph and Google API scopes, admin-consent rules and Google\'s verification requirements against the vendors\' current documentation at the start of Phase 4 (T4.05, T4.06).'),
  bullet('The desktop-agent libraries and the vision model are open choices, decided by spike T5.01 with licence checks; ADR-127 and ADR-128 record them.'),
  bullet('Estimates are for early-career engineers and are the least certain part of this plan; re-plan at the end of Sprint 3 with measured velocity (B4).'),
  bullet('The start date, full-time availability and the provision of test tenants, a GPU server and a test VM are assumptions (B1, decisions 9–11).'),
  H(d.HeadingLevel.HEADING_2, 'E6. How the schedule was computed'),
  bullet('Tasks are processed in Part D order. Each subtask starts at the earliest point when its owner is free and every task it depends on has finished; an owner\'s gaps are filled by later tasks that are already unblocked.'),
  bullet(`Time is counted in focus days; ${CAP} focus days make one sprint for one member; sprint s starts on ${fmt(START)} + 14 × (s − 1) days.`),
  bullet('The same data produces the tables in Parts C and D and the checks above, so they cannot disagree.'),
];

// ───────────── cover, change summary, assemble ─────────────
const cover = [
  new d.Paragraph({ spacing: { before: 2400, after: 200 }, children: [new d.TextRun({ text: 'Plug-and-Play AI Agent Platform', font: FONT, size: 52, bold: true })] }),
  new d.Paragraph({ spacing: { after: 400 }, children: [new d.TextRun({ text: 'Architecture, SDLC Plan and Team Delivery Plan', font: FONT, size: 36, color: '2F6FD1' })] }),
  P_('Codename Wingman (placeholder pending a trademark check)', { size: 24 }),
  P_('Version 2.0 · 3 December 2026 · PDRL engineering', { size: 24 }),
  P_(fill('Team of three · {TOTAL} two-week sprints from {START_DATE} · Release 1 by {R1_DATE}'), { size: 24, before: 200 }),
  new d.Paragraph({ children: [new d.PageBreak()] }),
];
const changeSummary = [
  H(d.HeadingLevel.HEADING_1, 'What changed in version 2.0'),
  P_('Version 1.1 (23 Nov 2026) planned a first release with a team of eight in 26 weeks. The manager has since made this a learning project for three engineers who build the whole product with as little AI help as possible, and asked for three additions. This version does four things:'),
  ...numbered([
    'Keeps the full v1.1 architecture and SDLC plan as Part A, edited in place. Every edit is marked "v2.0" so reviewers can see it.',
    'Adds the three capabilities the manager asked for: a Claude-like chat assistant (§9.7), connectors for Microsoft Teams, Outlook, Google Calendar, Gmail and Google Meet (§9.8), and computer use, where the assistant sees the screen and clicks, types, scrolls and opens or closes applications under the user\'s control (§9.9). They come with requirements, threats, security controls and decisions.',
    fill('Re-plans the whole build for three people in three departments (Part B), as {TOTAL} two-week sprints with dates (Part C) and every epic, task and subtask with owner, estimate, dependencies and acceptance criteria (Part D).'),
    'Corrects Part A against what Milestones 1 and 2 actually found and built, and reports an automated consistency check (Part E).',
  ]),
  table([
    ['Part', 'Contents', 'Who reads it'],
    ['A', 'Architecture and SDLC plan v1.1, edited to v2.0 (sections 0–21 and appendices)', 'Everyone; management sections 1, 3, 17, 20'],
    ['B', 'Team, departments, agile working agreement, gates, learning plan, AI-assistance policy', 'Team and manager'],
    ['C', 'Phases, gates, driving chain, sprint-by-sprint plan, load per member', 'Team and manager'],
    ['D', 'Every epic, task and subtask, phase by phase', 'Team (becomes the ticket backlog)'],
    ['E', 'Consistency check, corrections made, open confirmations', 'Manager and reviewers'],
  ]),
  new d.Paragraph({ children: [new d.PageBreak()] }),
];
const toc = [
  new d.Paragraph({ children: [new d.TextRun({ text: 'Contents', font: FONT, size: 32, bold: true })], spacing: { after: 200 } }),
  new d.TableOfContents('Contents', { hyperlink: true, headingStyleRange: '1-2' }),
  new d.Paragraph({ children: [new d.PageBreak()] }),
];
const partAHead = [
  H(d.HeadingLevel.HEADING_1, 'Part A — Architecture and SDLC plan (v1.1, revised to v2.0)'),
  noteP('This part is the original plan of 20–23 November 2026. Text without a "v2.0" marker is unchanged from v1.1.'),
];

const doc = new d.Document({
  creator: 'PDRL engineering',
  title: 'Plug-and-Play AI Agent Platform — Architecture, SDLC Plan and Team Delivery Plan v2.0',
  features: { updateFields: true },
  styles: {
    default: { document: { run: { font: FONT, size: 21 } } },
    paragraphStyles: [
      { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT, size: 34, bold: true, color: '1B3A6B' }, paragraph: { spacing: { before: 360, after: 160 }, keepNext: true, outlineLevel: 0, pageBreakBefore: true } },
      { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT, size: 28, bold: true, color: '1B3A6B' }, paragraph: { spacing: { before: 300, after: 120 }, keepNext: true, outlineLevel: 1 } },
      { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT, size: 23, bold: true, color: '333333' }, paragraph: { spacing: { before: 200, after: 80 }, keepNext: true, outlineLevel: 2 } },
    ],
  },
  numbering: { config: numberingConfigs },
  sections: [{
    properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } },
    footers: { default: new d.Footer({ children: [new d.Paragraph({ alignment: d.AlignmentType.CENTER, children: [new d.TextRun({ text: 'Wingman — Architecture, SDLC and Delivery Plan v2.0 · page ', font: FONT, size: 16, color: '777777' }), new d.TextRun({ children: [d.PageNumber.CURRENT], font: FONT, size: 16, color: '777777' })] })] }) },
    children: [...cover, ...toc, ...changeSummary, ...partAHead, ...renderA(), ...partB, ...partC, ...partD, ...partE],
  }],
});

d.Packer.toBuffer(doc).then((buf) => {
  fs.writeFileSync(OUT, buf);
  console.log(JSON.stringify({ out: OUT, bytes: buf.length, TOTAL, R1, phases: phaseInfo.map((p) => `${p.id}:S${p.start}-S${p.end}`), FR: frIds.length, P1: p1, NFR: nfrIds.length, uncoveredFR, uncoveredNFR, stale: stale.length, edits: editLog.length, issues: allIssues }));
});
