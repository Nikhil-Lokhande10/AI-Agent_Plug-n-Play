-- Applied by `wingman demo seed` after SET ROLE demo_owner (02 §1.1).
CREATE SCHEMA ops AUTHORIZATION demo_owner;

CREATE TABLE ops.operators (
  id          uuid PRIMARY KEY,
  name        text NOT NULL,
  home_state  text NOT NULL
);

CREATE TABLE ops.pilots (
  id            uuid PRIMARY KEY,
  operator_id   uuid NOT NULL REFERENCES ops.operators(id),
  name          text NOT NULL,
  home_district text NOT NULL,
  joined_on     date NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  UNIQUE (operator_id, name)
);

CREATE TABLE ops.drones (
  id               uuid PRIMARY KEY,
  operator_id      uuid NOT NULL REFERENCES ops.operators(id),
  serial           text NOT NULL UNIQUE,
  model            text NOT NULL,
  category         text NOT NULL CHECK (category IN ('agri','survey','surveillance')),
  commissioned_on  date NOT NULL,
  status           text NOT NULL CHECK (status IN ('active','grounded','retired'))
);

CREATE TABLE ops.flights (
  id            uuid PRIMARY KEY,
  operator_id   uuid NOT NULL REFERENCES ops.operators(id),
  drone_id      uuid NOT NULL REFERENCES ops.drones(id),
  pilot_id      uuid NOT NULL REFERENCES ops.pilots(id),
  started_at    timestamptz NOT NULL,
  ended_at      timestamptz NOT NULL,
  duration_min  numeric(6,1) NOT NULL CHECK (duration_min > 0),
  distance_km   numeric(7,2) NOT NULL CHECK (distance_km >= 0),
  district      text NOT NULL,
  mission_type  text NOT NULL CHECK (mission_type IN ('spray','survey','surveillance','training')),
  status        text NOT NULL CHECK (status IN ('completed','aborted','failed')),
  CHECK (ended_at > started_at)
);

CREATE TABLE ops.spray_jobs (
  id               uuid PRIMARY KEY,
  operator_id      uuid NOT NULL REFERENCES ops.operators(id),
  flight_id        uuid NOT NULL UNIQUE REFERENCES ops.flights(id),
  crop             text NOT NULL,
  chemical         text NOT NULL,
  planned_area_ha  numeric(8,2) NOT NULL CHECK (planned_area_ha > 0),
  sprayed_area_ha  numeric(8,2) NOT NULL CHECK (sprayed_area_ha >= 0),
  overlap_area_ha  numeric(8,2) NOT NULL CHECK (overlap_area_ha >= 0),
  litres_used      numeric(8,2) NOT NULL CHECK (litres_used >= 0),
  CHECK (sprayed_area_ha - overlap_area_ha <= planned_area_ha)
);

CREATE TABLE ops.incidents (
  id           uuid PRIMARY KEY,
  operator_id  uuid NOT NULL REFERENCES ops.operators(id),
  flight_id    uuid NOT NULL REFERENCES ops.flights(id),
  occurred_at  timestamptz NOT NULL,
  severity     text NOT NULL CHECK (severity IN ('minor','major','critical')),
  category     text NOT NULL CHECK (category IN ('hard_landing','link_loss','battery','gps','collision','other')),
  notes        text NOT NULL            -- free text; deliberately NOT in the semantic layer
);

CREATE TABLE ops.maintenance_events (
  id              uuid PRIMARY KEY,
  operator_id     uuid NOT NULL REFERENCES ops.operators(id),
  drone_id        uuid NOT NULL REFERENCES ops.drones(id),
  performed_on    date NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('scheduled','inspection','repair')),
  cost_inr        numeric(10,2) NOT NULL CHECK (cost_inr >= 0),
  downtime_hours  numeric(6,1) NOT NULL CHECK (downtime_hours >= 0)
);

CREATE INDEX ON ops.flights (operator_id, started_at);
CREATE INDEX ON ops.flights (drone_id);
CREATE INDEX ON ops.flights (pilot_id);
CREATE INDEX ON ops.incidents (operator_id, occurred_at);
CREATE INDEX ON ops.incidents (flight_id);
CREATE INDEX ON ops.maintenance_events (operator_id, performed_on);
CREATE INDEX ON ops.maintenance_events (drone_id);
