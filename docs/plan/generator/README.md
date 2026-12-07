# Plan generator

Rebuilds `../Wingman-Architecture-SDLC-and-Delivery-Plan-v2.0.docx` from data, so the schedule can be re-planned (Part B §B4).

- `plan.js` — phases, epics, tasks, subtasks (owner, estimate in focus days, dependencies, acceptance criteria). Edit this to re-plan.
- `sched.js` — scheduler and checks. `node sched.js` prints sprints, per-member load and any issue.
- `content.js` — the v2.0 edits applied to the v1.1 plan (`original.json`, extracted from the v1.1 .docx) and the new requirement/design text.
- `build.js` — assembles the document and refuses to build if any check fails.
- `figs.py` — draws `arch-v2.png` and `gantt.png` (needs matplotlib; reads `phases.json`).

Rebuild (Node 24, Python 3):

```
npm i docx@9
node -e "const {schedule}=require('./sched.js');const {phases}=require('./plan.js');const s=schedule();require('fs').writeFileSync('phases.json',JSON.stringify(phases.map(p=>{const ts=s.filter(t=>t.phase===p.id);return {id:p.id,name:p.name,start:Math.min(...ts.map(t=>t.start)),finish:Math.max(...ts.map(t=>t.finish)),byOwner:['A','B','C'].map(o=>{const ss=ts.flatMap(t=>t.subsOut.filter(x=>x.owner===o));return ss.length?{o,start:Math.min(...ss.map(x=>x.start)),finish:Math.max(...ss.map(x=>x.end))}:null}).filter(Boolean)}})))"
python figs.py
node build.js ../Wingman-Architecture-SDLC-and-Delivery-Plan-v2.0.docx
```

Open the result in Word and update the table of contents (Word offers to update fields on open).
