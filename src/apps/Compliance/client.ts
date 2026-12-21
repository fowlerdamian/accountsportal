// Compliance data lives in the PORTAL Supabase project, behind company-domain RLS
// (tables compliance_supporting_docs / compliance_actions / compliance_header_config
// and the private compliance-evidence bucket — see migration 20261221000001).
//
// It used to live in a separate legacy "MyAudit" project that this app queried
// with a public anon key and no session, which left it readable by anyone.
// `auditSupabase` is kept as the export name so call sites stay the same.
export { supabase as auditSupabase } from '@portal/lib/supabase';
