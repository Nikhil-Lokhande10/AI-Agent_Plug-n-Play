-- Applied by `wingman demo seed` after the data is loaded (02 §1.2).
-- NULLIF(..., '') makes a reset transaction-local setting fail closed instead of erroring.

ALTER TABLE ops.pilots ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.pilots FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON ops.pilots FOR SELECT
  USING (operator_id = NULLIF(current_setting('app.tenant', true), '')::uuid);

ALTER TABLE ops.drones ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.drones FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON ops.drones FOR SELECT
  USING (operator_id = NULLIF(current_setting('app.tenant', true), '')::uuid);

ALTER TABLE ops.flights ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.flights FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON ops.flights FOR SELECT
  USING (operator_id = NULLIF(current_setting('app.tenant', true), '')::uuid);

ALTER TABLE ops.spray_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.spray_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON ops.spray_jobs FOR SELECT
  USING (operator_id = NULLIF(current_setting('app.tenant', true), '')::uuid);

ALTER TABLE ops.incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.incidents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON ops.incidents FOR SELECT
  USING (operator_id = NULLIF(current_setting('app.tenant', true), '')::uuid);

ALTER TABLE ops.maintenance_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.maintenance_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON ops.maintenance_events FOR SELECT
  USING (operator_id = NULLIF(current_setting('app.tenant', true), '')::uuid);

ALTER TABLE ops.operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.operators FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON ops.operators FOR SELECT
  USING (id = NULLIF(current_setting('app.tenant', true), '')::uuid);
