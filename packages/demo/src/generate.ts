import { Temporal } from '@wingman/shared';
import {
  CHEMICAL,
  CROPS_BY_SEASON,
  MISSION,
  type Mission,
  NOTE_TEMPLATES,
  RATE,
  SENTINEL_NOTE,
  SENTINEL_PILOT,
  type Status,
  TENANTS,
} from './config.js';
import { Rng } from './prng.js';

type Row = (string | number | boolean)[];
export interface DemoData {
  operators: Row[];
  pilots: Row[];
  drones: Row[];
  flights: Row[];
  spray_jobs: Row[];
  incidents: Row[];
  maintenance_events: Row[];
}

const PD = Temporal.PlainDate;
const FIRST_DAY = PD.from('2025-12-01');
const LAST_DAY = PD.from('2026-11-14');
const RETIRE_CUTOFF = PD.from('2026-09-01');
const IST = '+05:30'; // Asia/Kolkata has no DST, so the offset is constant.

/** Integer tenths/hundredths → decimal string, so no float rounding can differ between machines. */
const dec = (n: number, places: 1 | 2) => {
  const d = places === 1 ? 10 : 100;
  return `${Math.floor(n / d)}.${String(n % d).padStart(places, '0')}`;
};
const ts = (dt: Temporal.PlainDateTime) => `${dt.toString({ smallestUnit: 'second' })}${IST}`;
const uniformDate = (rng: Rng, from: string, to: string) => {
  const a = PD.from(from);
  return a.add({ days: rng.int(0, a.until(PD.from(to)).days) }).toString();
};
const season = (month: number) =>
  month >= 6 && month <= 10 ? 'monsoon' : month >= 3 && month <= 5 ? 'summer' : 'winter';

/** 02 §2: deterministic demo data. Every random draw happens in a fixed order. */
export function generateDemoData(seed = 20261115, scale = 1): DemoData {
  if (!(scale >= 0.05 && scale <= 1)) throw new Error('--scale must be between 0.05 and 1');
  const rng = new Rng(seed);
  const out: DemoData = {
    operators: [],
    pilots: [],
    drones: [],
    flights: [],
    spray_jobs: [],
    incidents: [],
    maintenance_events: [],
  };
  for (const t of TENANTS) out.operators.push([t.id, t.name, 'Maharashtra']);

  // 1. Pilots
  const pilots = new Map<string, [string, number][]>(); // tenant → [pilotId, weight]
  for (const t of TENANTS) {
    const list: [string, number][] = [];
    const names = t.slug === 'krishi' ? [...t.pilots, SENTINEL_PILOT] : t.pilots;
    for (const name of names) {
      const id = rng.uuid();
      const home = rng.weighted(t.districts);
      out.pilots.push([id, t.id, name, home, uniformDate(rng, '2023-01-01', '2025-06-30'), true]);
      list.push([id, name === SENTINEL_PILOT ? 0.2 : 1]);
    }
    pilots.set(t.id, list);
  }

  // 2. Drones
  type Drone = { id: string; serial: string; category: string; status: string };
  const drones = new Map<string, Drone[]>();
  for (const t of TENANTS) {
    const list: Drone[] = [];
    for (const m of t.drones)
      for (let n = 1; n <= m.count; n++) {
        const d = {
          id: rng.uuid(),
          serial: `${t.code}-${m.code}-${String(n).padStart(2, '0')}`,
          category: m.category,
          status: m.special?.[n] ?? 'active',
        };
        out.drones.push([
          d.id,
          t.id,
          d.serial,
          m.model,
          m.category,
          uniformDate(rng, '2024-01-01', '2025-11-01'),
          d.status,
        ]);
        list.push(d);
      }
    drones.set(t.id, list);
  }

  // 3–5. Flights, spray jobs, incidents
  const completedByDrone = new Map<string, { start: string; tenths: number }[]>();
  const repairs: { droneId: string; date: string; severity: string }[] = [];
  let incidentNo = 0;
  for (let day = FIRST_DAY; PD.compare(day, LAST_DAY) <= 0; day = day.add({ days: 1 })) {
    const seasonFactor = { monsoon: 14, winter: 10, summer: 7 }[season(day.month)];
    const weekday = day.dayOfWeek === 7 ? 4 : day.dayOfWeek === 6 ? 8 : 10;
    for (const t of TENANTS) {
      const lambda100 = t.base * seasonFactor * weekday; // λ × 100
      const raw = Math.max(0, Math.floor((lambda100 + rng.float() * 200 - 50) / 100));
      const count = Math.floor(raw * scale);
      const eligible = (drones.get(t.id) as Drone[]).filter(
        (d) => d.status === 'active' || PD.compare(day, RETIRE_CUTOFF) < 0,
      );
      for (let k = 0; k < count; k++) {
        const id = rng.uuid();
        const drone = eligible[Math.floor(rng.float() * eligible.length)] as Drone;
        const mission: Mission =
          drone.category === 'agri'
            ? rng.weighted([
                ['spray', 90],
                ['training', 10],
              ] as const)
            : (drone.category as Mission);
        const pilotId = rng.weighted(pilots.get(t.id) as [string, number][]);
        const district = rng.weighted(t.districts);
        const startDt = day.toPlainDateTime({ hour: 0 }).add({ minutes: rng.int(360, 1050) });
        let tenths = rng.int(MISSION[mission].minT, MISSION[mission].maxT);
        const status = rng.weighted([
          ['completed', 92],
          ['aborted', 6],
          ['failed', 2],
        ] as const) as Status;
        if (status === 'aborted') tenths = Math.max(5, Math.round((tenths * 4) / 10));
        if (status === 'failed') tenths = Math.max(5, Math.round(tenths / 4));
        const endDt = startDt.add({ seconds: tenths * 6 });
        const km100 = Math.round((tenths * MISSION[mission].speed * rng.int(90, 110)) / 10000);
        const start = ts(startDt);
        out.flights.push([
          id,
          t.id,
          drone.id,
          pilotId,
          start,
          ts(endDt),
          dec(tenths, 1),
          dec(km100, 2),
          district,
          mission,
          status,
        ]);
        if (status === 'completed')
          completedByDrone.set(drone.id, [...(completedByDrone.get(drone.id) ?? []), { start, tenths }]);

        if (mission === 'spray' && status !== 'failed') {
          const sprayId = rng.uuid();
          const crop = rng.weighted(CROPS_BY_SEASON[season(day.month)]);
          const planned = rng.int(100, 600);
          const coverage = status === 'completed' ? rng.int(88, 99) : rng.int(30, 70);
          const effective = Math.min(Math.round((planned * coverage) / 100), planned);
          const overlap = Math.round((planned * rng.int(2, 10)) / 100);
          const sprayed = effective + overlap;
          const litres = Math.round((sprayed * (RATE[crop] as number) * rng.int(95, 105)) / 100);
          out.spray_jobs.push([
            sprayId,
            t.id,
            id,
            crop,
            CHEMICAL[crop] as string,
            dec(planned, 2),
            dec(sprayed, 2),
            dec(overlap, 2),
            dec(litres, 2),
          ]);
        }

        const p = { completed: 0.015, aborted: 0.25, failed: 0.6 }[status];
        if (rng.float() < p) {
          const incidentId = rng.uuid();
          const at = startDt.add({ seconds: rng.int(0, tenths * 6) });
          const severity = rng.weighted(
            status === 'failed'
              ? ([
                  ['minor', 30],
                  ['major', 50],
                  ['critical', 20],
                ] as const)
              : ([
                  ['minor', 70],
                  ['major', 25],
                  ['critical', 5],
                ] as const),
          );
          const category = rng.weighted([
            ['hard_landing', 25],
            ['link_loss', 25],
            ['battery', 20],
            ['gps', 15],
            ['collision', 5],
            ['other', 10],
          ] as const);
          const template = NOTE_TEMPLATES[rng.int(0, NOTE_TEMPLATES.length - 1)] as string;
          incidentNo++;
          const notes =
            incidentNo % 50 === 0 ? SENTINEL_NOTE : template.replace('{category}', category.replace('_', ' '));
          out.incidents.push([incidentId, t.id, id, ts(at), severity, category, notes]);
          if (severity !== 'minor')
            repairs.push({ droneId: drone.id, date: at.toPlainDate().add({ days: 1 }).toString(), severity });
        }
      }
    }
  }

  // 6. Maintenance: build all events, sort by (serial, performed_on, kind), then draw IDs and amounts.
  const allDrones = TENANTS.flatMap((t) => (drones.get(t.id) as Drone[]).map((d) => ({ ...d, operator: t.id })));
  const events: { operator: string; drone: string; serial: string; date: string; kind: string; severity?: string }[] =
    [];
  for (const d of [...allDrones].sort((a, b) => (a.serial < b.serial ? -1 : 1))) {
    for (let m = FIRST_DAY; PD.compare(m, PD.from('2026-11-01')) <= 0; m = m.add({ months: 1 }))
      events.push({ operator: d.operator, drone: d.id, serial: d.serial, date: m.toString(), kind: 'inspection' });
    let acc = 0;
    const flights = [...(completedByDrone.get(d.id) ?? [])].sort((a, b) =>
      a.start < b.start ? -1 : a.start > b.start ? 1 : 0,
    );
    for (const f of flights) {
      const before = Math.floor(acc / 15000); // 25 h = 15,000 tenths of a minute
      acc += f.tenths;
      const crossed = Math.floor(acc / 15000) - before;
      const date = PD.from(f.start.slice(0, 10)).add({ days: 1 }).toString();
      for (let c = 0; c < crossed; c++)
        events.push({ operator: d.operator, drone: d.id, serial: d.serial, date, kind: 'scheduled' });
    }
    for (const r of repairs.filter((x) => x.droneId === d.id))
      events.push({
        operator: d.operator,
        drone: d.id,
        serial: d.serial,
        date: r.date,
        kind: 'repair',
        severity: r.severity,
      });
  }
  const kept = events
    .filter((e) => e.date <= LAST_DAY.toString())
    .map((e, i) => ({ e, i }))
    .sort((a, b) =>
      a.e.serial < b.e.serial
        ? -1
        : a.e.serial > b.e.serial
          ? 1
          : a.e.date < b.e.date
            ? -1
            : a.e.date > b.e.date
              ? 1
              : a.e.kind < b.e.kind
                ? -1
                : a.e.kind > b.e.kind
                  ? 1
                  : a.i - b.i,
    );
  for (const { e } of kept) {
    const id = rng.uuid();
    const [cost, down] =
      e.kind === 'inspection'
        ? [rng.int(50000, 150000), rng.int(5, 20)]
        : e.kind === 'scheduled'
          ? [rng.int(150000, 400000), rng.int(20, 60)]
          : e.severity === 'critical'
            ? [rng.int(2000000, 6000000), rng.int(360, 960)]
            : [rng.int(500000, 2000000), rng.int(120, 360)];
    out.maintenance_events.push([id, e.operator, e.drone, e.date, e.kind, dec(cost, 2), dec(down, 1)]);
  }
  return out;
}
