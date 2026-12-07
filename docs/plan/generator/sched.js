// Gap-filling list scheduler + consistency checks for plan.js.
const { members, phases, epics, tasks } = require('./plan.js');

const CAP = 8; // focus days per member per 2-week sprint (2 days kept for ceremonies, learning, review)
const START = new Date(Date.UTC(2027, 0, 4)); // Sprint 1 starts Monday 4 January 2027

const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
const fmt = (d) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const sprintStart = (s) => addDays(START, (s - 1) * 14);
const sprintEnd = (s) => addDays(START, (s - 1) * 14 + 11); // Friday of week 2
const sprintOf = (day) => Math.floor(day / CAP) + 1;

function schedule() {
  const busy = { A: [], B: [], C: [] }; // sorted [start,end) intervals
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const out = [];
  const place = (owner, earliest, len) => {
    const iv = busy[owner];
    let t = earliest;
    for (const [s, e] of iv) {
      if (t + len <= s) break;
      if (e > t) t = e;
    }
    iv.push([t, t + len]);
    iv.sort((a, b) => a[0] - b[0]);
    return t;
  };
  for (const t of tasks) {
    const earliest = Math.max(0, ...t.deps.map((d) => byId.get(d).finish ?? Infinity));
    t.subsOut = [];
    const lastByOwner = {};
    t.subs.forEach(([title, owner, days], i) => {
      const e = Math.max(earliest, lastByOwner[owner] ?? 0); // same owner works a task's subtasks in order
      const s = place(owner, e, days);
      lastByOwner[owner] = s + days;
      t.subsOut.push({ id: `${t.id.replace('T', 'S')}.${String(i + 1).padStart(2, '0')}`, title, owner, days, start: s, end: s + days, sprint: sprintOf(s), endSprint: sprintOf(s + days - 0.001) });
    });
    t.start = Math.min(...t.subsOut.map((x) => x.start));
    t.finish = Math.max(...t.subsOut.map((x) => x.end));
    t.sprint = sprintOf(t.start);
    t.endSprint = sprintOf(t.finish - 0.001);
    t.phase = epics.find((e) => e.e === t.e).p;
    out.push(t);
  }
  return out;
}

function checks(sched) {
  const issues = [];
  const ids = new Set();
  for (const t of sched) {
    if (ids.has(t.id)) issues.push(`duplicate task id ${t.id}`);
    ids.add(t.id);
    if (!epics.find((e) => e.e === t.e)) issues.push(`${t.id}: unknown epic ${t.e}`);
    if (!t.ac?.length) issues.push(`${t.id}: no acceptance criteria`);
    for (const d of t.deps) {
      const dt = sched.find((x) => x.id === d);
      if (!dt) issues.push(`${t.id}: unknown dependency ${d}`);
      else if (dt.finish > t.start + 1e-9) issues.push(`${t.id} starts (day ${t.start}) before dependency ${d} finishes (day ${dt.finish})`);
      if (sched.indexOf(dt) > sched.indexOf(t)) issues.push(`${t.id}: dependency ${d} is listed after it`);
    }
    for (const s of t.subsOut) {
      if (!members[s.owner]) issues.push(`${s.id}: unknown owner ${s.owner}`);
      if (!(s.days > 0 && s.days <= 6)) issues.push(`${s.id}: estimate ${s.days} outside 0–6 days (split it)`);
    }
  }
  // per member per sprint load
  const load = {};
  for (const t of sched)
    for (const s of t.subsOut)
      for (let d = s.start; d < s.end; d += 0.5) {
        const sp = sprintOf(d);
        load[`${s.owner}:${sp}`] = (load[`${s.owner}:${sp}`] ?? 0) + 0.5;
      }
  for (const [k, v] of Object.entries(load)) if (v > CAP + 1e-9) issues.push(`overload ${k}: ${v} days > ${CAP}`);
  // overlapping intervals per owner
  for (const o of Object.keys(members)) {
    const iv = sched.flatMap((t) => t.subsOut.filter((s) => s.owner === o)).sort((a, b) => a.start - b.start);
    for (let i = 1; i < iv.length; i++) if (iv[i].start < iv[i - 1].end - 1e-9) issues.push(`overlap ${o}: ${iv[i - 1].id} and ${iv[i].id}`);
  }
  return { issues, load };
}

module.exports = { schedule, checks, CAP, START, sprintStart, sprintEnd, fmt, sprintOf };

if (require.main === module) {
  const s = schedule();
  const { issues, load } = checks(s);
  const maxSprint = Math.max(...s.map((t) => t.endSprint));
  console.log('tasks', s.length, 'subtasks', s.reduce((n, t) => n + t.subsOut.length, 0), 'sprints', maxSprint);
  for (const p of phases) {
    const ts = s.filter((t) => t.phase === p.id);
    console.log(p.id, 'S' + Math.min(...ts.map((t) => t.sprint)), '-', 'S' + Math.max(...ts.map((t) => t.endSprint)), 'days', ts.reduce((n, t) => n + t.subsOut.reduce((m, x) => m + x.days, 0), 0));
  }
  for (const o of ['A', 'B', 'C']) {
    const row = [];
    for (let sp = 1; sp <= maxSprint; sp++) row.push(String(load[`${o}:${sp}`] ?? 0).padStart(3));
    console.log(o, row.join(''));
  }
  console.log('issues', issues.length, issues.slice(0, 30));
}
