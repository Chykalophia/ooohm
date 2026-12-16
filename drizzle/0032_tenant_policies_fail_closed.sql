-- Tenant isolation, fail-closed (ADR-0004, as approved in docs/architecture-plan/05-roles-and-rls-proposal.md).
-- Replaces 0031's policies, which let a transaction that named no company see every company.
-- A row is visible or writable only when it belongs to the company the transaction names in
-- `app.company_id`, or when the transaction declares a named cross-company reason in
-- `app.cross_company` (src/db/tenant-scope.ts lists the reasons). Unset means nothing.
-- Still off until an owner runs `pnpm db:rls on`, which also FORCEs it, so a single-login
-- deployment (the table owner) is bound too.
--> statement-breakpoint
DROP POLICY IF EXISTS leave_requests_tenant_select ON leave_requests;
--> statement-breakpoint
CREATE POLICY leave_requests_tenant_select ON leave_requests FOR SELECT USING (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS leave_requests_tenant_insert ON leave_requests;
--> statement-breakpoint
CREATE POLICY leave_requests_tenant_insert ON leave_requests FOR INSERT WITH CHECK (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS leave_requests_tenant_update ON leave_requests;
--> statement-breakpoint
CREATE POLICY leave_requests_tenant_update ON leave_requests FOR UPDATE USING (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '') WITH CHECK (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS leave_requests_tenant_delete ON leave_requests;
--> statement-breakpoint
CREATE POLICY leave_requests_tenant_delete ON leave_requests FOR DELETE USING (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS api_keys_tenant_select ON api_keys;
--> statement-breakpoint
CREATE POLICY api_keys_tenant_select ON api_keys FOR SELECT USING (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS api_keys_tenant_insert ON api_keys;
--> statement-breakpoint
CREATE POLICY api_keys_tenant_insert ON api_keys FOR INSERT WITH CHECK (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS api_keys_tenant_update ON api_keys;
--> statement-breakpoint
CREATE POLICY api_keys_tenant_update ON api_keys FOR UPDATE USING (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '') WITH CHECK (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS api_keys_tenant_delete ON api_keys;
--> statement-breakpoint
CREATE POLICY api_keys_tenant_delete ON api_keys FOR DELETE USING (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS webhook_endpoints_tenant_select ON webhook_endpoints;
--> statement-breakpoint
CREATE POLICY webhook_endpoints_tenant_select ON webhook_endpoints FOR SELECT USING (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS webhook_endpoints_tenant_insert ON webhook_endpoints;
--> statement-breakpoint
CREATE POLICY webhook_endpoints_tenant_insert ON webhook_endpoints FOR INSERT WITH CHECK (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS webhook_endpoints_tenant_update ON webhook_endpoints;
--> statement-breakpoint
CREATE POLICY webhook_endpoints_tenant_update ON webhook_endpoints FOR UPDATE USING (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '') WITH CHECK (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS webhook_endpoints_tenant_delete ON webhook_endpoints;
--> statement-breakpoint
CREATE POLICY webhook_endpoints_tenant_delete ON webhook_endpoints FOR DELETE USING (company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS audit_log_tenant_select ON audit_log;
--> statement-breakpoint
CREATE POLICY audit_log_tenant_select ON audit_log FOR SELECT USING (company_id IS NULL OR company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS audit_log_tenant_insert ON audit_log;
--> statement-breakpoint
CREATE POLICY audit_log_tenant_insert ON audit_log FOR INSERT WITH CHECK (company_id IS NULL OR company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS audit_log_tenant_update ON audit_log;
--> statement-breakpoint
CREATE POLICY audit_log_tenant_update ON audit_log FOR UPDATE USING (company_id IS NULL OR company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '') WITH CHECK (company_id IS NULL OR company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS audit_log_tenant_delete ON audit_log;
--> statement-breakpoint
CREATE POLICY audit_log_tenant_delete ON audit_log FOR DELETE USING (company_id IS NULL OR company_id::text = current_setting('app.company_id', true) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS leave_request_days_tenant_select ON leave_request_days;
--> statement-breakpoint
CREATE POLICY leave_request_days_tenant_select ON leave_request_days FOR SELECT USING (EXISTS (SELECT 1 FROM leave_requests r WHERE r.id = request_id AND r.company_id::text = current_setting('app.company_id', true)) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS leave_request_days_tenant_insert ON leave_request_days;
--> statement-breakpoint
CREATE POLICY leave_request_days_tenant_insert ON leave_request_days FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM leave_requests r WHERE r.id = request_id AND r.company_id::text = current_setting('app.company_id', true)) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS leave_request_days_tenant_update ON leave_request_days;
--> statement-breakpoint
CREATE POLICY leave_request_days_tenant_update ON leave_request_days FOR UPDATE USING (EXISTS (SELECT 1 FROM leave_requests r WHERE r.id = request_id AND r.company_id::text = current_setting('app.company_id', true)) OR current_setting('app.cross_company', true) <> '') WITH CHECK (EXISTS (SELECT 1 FROM leave_requests r WHERE r.id = request_id AND r.company_id::text = current_setting('app.company_id', true)) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS leave_request_days_tenant_delete ON leave_request_days;
--> statement-breakpoint
CREATE POLICY leave_request_days_tenant_delete ON leave_request_days FOR DELETE USING (EXISTS (SELECT 1 FROM leave_requests r WHERE r.id = request_id AND r.company_id::text = current_setting('app.company_id', true)) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS allowances_tenant_select ON allowances;
--> statement-breakpoint
CREATE POLICY allowances_tenant_select ON allowances FOR SELECT USING (EXISTS (SELECT 1 FROM leave_types t WHERE t.id = leave_type_id AND t.company_id::text = current_setting('app.company_id', true)) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS allowances_tenant_insert ON allowances;
--> statement-breakpoint
CREATE POLICY allowances_tenant_insert ON allowances FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM leave_types t WHERE t.id = leave_type_id AND t.company_id::text = current_setting('app.company_id', true)) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS allowances_tenant_update ON allowances;
--> statement-breakpoint
CREATE POLICY allowances_tenant_update ON allowances FOR UPDATE USING (EXISTS (SELECT 1 FROM leave_types t WHERE t.id = leave_type_id AND t.company_id::text = current_setting('app.company_id', true)) OR current_setting('app.cross_company', true) <> '') WITH CHECK (EXISTS (SELECT 1 FROM leave_types t WHERE t.id = leave_type_id AND t.company_id::text = current_setting('app.company_id', true)) OR current_setting('app.cross_company', true) <> '');
--> statement-breakpoint
DROP POLICY IF EXISTS allowances_tenant_delete ON allowances;
--> statement-breakpoint
CREATE POLICY allowances_tenant_delete ON allowances FOR DELETE USING (EXISTS (SELECT 1 FROM leave_types t WHERE t.id = leave_type_id AND t.company_id::text = current_setting('app.company_id', true)) OR current_setting('app.cross_company', true) <> '');
