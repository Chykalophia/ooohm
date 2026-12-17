-- Tenant isolation policies (ADR-0004), created but NOT switched on: a table's policies apply only
-- once row-level security is enabled on it, which an owner does with `pnpm db:rls on` (and undoes
-- with `pnpm db:rls off`). Every transaction a service opens records its company in
-- `app.company_id` (inTransaction, src/modules/notifications/application/notify.ts).
-- A transaction that names no company (unset, or empty after a pooled connection is reused)
-- sees everything, so work that spans companies (the outbox dispatcher, the rollover, sign-in
-- and key lookups) keeps working; a transaction that names one sees and writes only that
-- company's rows. The owner role is exempt (no FORCE).
--> statement-breakpoint
CREATE POLICY leave_requests_tenant_select ON leave_requests FOR SELECT USING (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY leave_requests_tenant_insert ON leave_requests FOR INSERT WITH CHECK (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY leave_requests_tenant_update ON leave_requests FOR UPDATE USING (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true)) WITH CHECK (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY leave_requests_tenant_delete ON leave_requests FOR DELETE USING (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY api_keys_tenant_select ON api_keys FOR SELECT USING (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY api_keys_tenant_insert ON api_keys FOR INSERT WITH CHECK (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY api_keys_tenant_update ON api_keys FOR UPDATE USING (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true)) WITH CHECK (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY api_keys_tenant_delete ON api_keys FOR DELETE USING (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY webhook_endpoints_tenant_select ON webhook_endpoints FOR SELECT USING (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY webhook_endpoints_tenant_insert ON webhook_endpoints FOR INSERT WITH CHECK (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY webhook_endpoints_tenant_update ON webhook_endpoints FOR UPDATE USING (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true)) WITH CHECK (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY webhook_endpoints_tenant_delete ON webhook_endpoints FOR DELETE USING (coalesce(current_setting('app.company_id', true), '') = '' OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY audit_log_tenant_select ON audit_log FOR SELECT USING (coalesce(current_setting('app.company_id', true), '') = '' OR company_id IS NULL OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY audit_log_tenant_insert ON audit_log FOR INSERT WITH CHECK (coalesce(current_setting('app.company_id', true), '') = '' OR company_id IS NULL OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY audit_log_tenant_update ON audit_log FOR UPDATE USING (coalesce(current_setting('app.company_id', true), '') = '' OR company_id IS NULL OR company_id::text = current_setting('app.company_id', true)) WITH CHECK (coalesce(current_setting('app.company_id', true), '') = '' OR company_id IS NULL OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY audit_log_tenant_delete ON audit_log FOR DELETE USING (coalesce(current_setting('app.company_id', true), '') = '' OR company_id IS NULL OR company_id::text = current_setting('app.company_id', true));
--> statement-breakpoint
CREATE POLICY leave_request_days_tenant_select ON leave_request_days FOR SELECT USING (coalesce(current_setting('app.company_id', true), '') = '' OR EXISTS (SELECT 1 FROM leave_requests r WHERE r.id = request_id AND r.company_id::text = current_setting('app.company_id', true)));
--> statement-breakpoint
CREATE POLICY leave_request_days_tenant_insert ON leave_request_days FOR INSERT WITH CHECK (coalesce(current_setting('app.company_id', true), '') = '' OR EXISTS (SELECT 1 FROM leave_requests r WHERE r.id = request_id AND r.company_id::text = current_setting('app.company_id', true)));
--> statement-breakpoint
CREATE POLICY leave_request_days_tenant_update ON leave_request_days FOR UPDATE USING (coalesce(current_setting('app.company_id', true), '') = '' OR EXISTS (SELECT 1 FROM leave_requests r WHERE r.id = request_id AND r.company_id::text = current_setting('app.company_id', true))) WITH CHECK (coalesce(current_setting('app.company_id', true), '') = '' OR EXISTS (SELECT 1 FROM leave_requests r WHERE r.id = request_id AND r.company_id::text = current_setting('app.company_id', true)));
--> statement-breakpoint
CREATE POLICY leave_request_days_tenant_delete ON leave_request_days FOR DELETE USING (coalesce(current_setting('app.company_id', true), '') = '' OR EXISTS (SELECT 1 FROM leave_requests r WHERE r.id = request_id AND r.company_id::text = current_setting('app.company_id', true)));
--> statement-breakpoint
CREATE POLICY allowances_tenant_select ON allowances FOR SELECT USING (coalesce(current_setting('app.company_id', true), '') = '' OR EXISTS (SELECT 1 FROM leave_types t WHERE t.id = leave_type_id AND t.company_id::text = current_setting('app.company_id', true)));
--> statement-breakpoint
CREATE POLICY allowances_tenant_insert ON allowances FOR INSERT WITH CHECK (coalesce(current_setting('app.company_id', true), '') = '' OR EXISTS (SELECT 1 FROM leave_types t WHERE t.id = leave_type_id AND t.company_id::text = current_setting('app.company_id', true)));
--> statement-breakpoint
CREATE POLICY allowances_tenant_update ON allowances FOR UPDATE USING (coalesce(current_setting('app.company_id', true), '') = '' OR EXISTS (SELECT 1 FROM leave_types t WHERE t.id = leave_type_id AND t.company_id::text = current_setting('app.company_id', true))) WITH CHECK (coalesce(current_setting('app.company_id', true), '') = '' OR EXISTS (SELECT 1 FROM leave_types t WHERE t.id = leave_type_id AND t.company_id::text = current_setting('app.company_id', true)));
--> statement-breakpoint
CREATE POLICY allowances_tenant_delete ON allowances FOR DELETE USING (coalesce(current_setting('app.company_id', true), '') = '' OR EXISTS (SELECT 1 FROM leave_types t WHERE t.id = leave_type_id AND t.company_id::text = current_setting('app.company_id', true)));

