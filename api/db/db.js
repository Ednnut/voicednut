const sqlite3 = require('sqlite3').verbose();
const { randomUUID } = require('crypto');
const path = require('path');
const {
    buildObjectiveTagsForFlow,
    getEffectiveObjectiveTags,
    getPrimaryFlowType,
    normalizeCallScriptFlowType,
    parseObjectiveTags,
} = require('../functions/FlowMetadata');
const { normalizeRelationshipProfileType } = require('../functions/Dating');
const { recordTranscriptPersistenceFailure } = require('../observability/callQualityMetrics');

const CALL_STATUS_ORDER = Object.freeze([
    'queued',
    'initiated',
    'ringing',
    'answered',
    'in-progress',
    'completed',
    'voicemail',
    'busy',
    'no-answer',
    'failed',
    'canceled',
]);
const CALL_ACTIVE_STATUSES = Object.freeze([
    'queued',
    'initiated',
    'ringing',
    'answered',
    'in-progress',
    'connecting',
]);
const CALL_DISPOSITION_STATE = 'call_disposition';
const VALID_CALL_DISPOSITIONS = Object.freeze([
    'tax_refund_status_answered',
    'tax_missing_docs_followup',
    'tax_notice_help_requested',
    'tax_consultation_booked',
    'tax_resolution_case_created',
    'bank_servicing_resolved',
    'bank_secure_followup_sent',
    'fraud_confirmed_legitimate',
    'fraud_denied_transaction',
    'fraud_uncertain_review_required',
    'collections_payment_link_sent',
    'collections_promise_to_pay',
    'collections_hardship_flagged',
    'collections_dispute_created',
    'low_confidence_safe_stop',
    'verification_incomplete',
    'policy_blocked',
]);
function normalizeCallStatusForDb(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/_/g, '-');
}

function normalizeCallDispositionForDb(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_');
}

function isValidCallDisposition(value) {
    return VALID_CALL_DISPOSITIONS.includes(normalizeCallDispositionForDb(value));
}

function parseJsonObjectForDb(value) {
    if (!value) return {};
    if (typeof value === 'object' && !Array.isArray(value)) return value;
    if (typeof value !== 'string') return {};
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
        return {};
    }
}

function normalizeSquareLinkType(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_')
        .slice(0, 80);
}

function addSquareSessionLink(links, related_type, related_id) {
    const relatedType = normalizeSquareLinkType(related_type);
    const relatedId = String(related_id || '').trim();
    if (!relatedType || !relatedId) return;
    links.push({ related_type: relatedType, related_id: relatedId.slice(0, 160) });
}

function collectSquarePaymentSessionLinks(external_id, payload = {}) {
    const links = [];
    const externalId = String(external_id || payload.external_id || '').trim();
    const metadata = parseJsonObjectForDb(payload.metadata);
    const relatedLinks = Array.isArray(payload.related_links) ? payload.related_links : [];

    addSquareSessionLink(links, 'external_id', externalId);
    if (String(payload.action || '').includes('payment_link')) {
        addSquareSessionLink(links, 'payment_link', externalId);
    }

    addSquareSessionLink(links, 'payment_link', metadata.payment_link_id);
    addSquareSessionLink(links, 'payment_link', metadata.checkout_session_id);
    addSquareSessionLink(links, 'payment_link', metadata.square_payment_link_id);
    addSquareSessionLink(links, 'order', metadata.order_id);
    addSquareSessionLink(links, 'payment', metadata.payment_id);
    addSquareSessionLink(links, 'payment', metadata.payment_intent_id);
    addSquareSessionLink(links, 'payment', metadata.square_payment_id);
    addSquareSessionLink(links, 'payment', metadata.square_resource_id);
    addSquareSessionLink(links, 'refund', metadata.refund_id);
    addSquareSessionLink(links, 'refund', metadata.square_refund_id);

    relatedLinks.forEach((link) => {
        if (!link || typeof link !== 'object') return;
        addSquareSessionLink(links, link.related_type || link.type, link.related_id || link.id);
    });

    const seen = new Set();
    return links.filter((link) => {
        const key = `${link.related_type}:${link.related_id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function parseDispositionStateRow(row) {
    if (!row?.data) return null;
    try {
        const parsed = JSON.parse(row.data);
        const disposition = normalizeCallDispositionForDb(parsed?.disposition);
        if (!isValidCallDisposition(disposition)) return null;
        return {
            ...(parsed && typeof parsed === 'object' ? parsed : {}),
            disposition,
            updated_at: row.timestamp || parsed?.updated_at || null,
        };
    } catch (_) {
        return null;
    }
}

function getCallStatusRank(status) {
    return CALL_STATUS_ORDER.indexOf(normalizeCallStatusForDb(status));
}

class EnhancedDatabase {
    constructor() {
        this.db = null;
        this.isInitialized = false;
        this.dbPath = path.join(__dirname, 'data.db');
        this.emailDlqColumnsEnsured = false;
        this.emailQueueColumnsEnsured = false;
        this.outboundRateLastCleanupMs = 0;
    }

    async applyConnectionPragmas() {
        if (!this.db) return;
        const runPragma = (sql) => new Promise((resolve, reject) => {
            this.db.run(sql, (err) => {
                if (err) reject(err);
                else resolve();
            });
        });

        // Improve durability/concurrency characteristics for SQLite in production-like workloads.
        await runPragma('PRAGMA foreign_keys = ON');
        await runPragma('PRAGMA journal_mode = WAL');
        await runPragma('PRAGMA synchronous = NORMAL');
        await runPragma('PRAGMA busy_timeout = 5000');
    }

    async initialize() {
        return new Promise((resolve, reject) => {
            this.db = new sqlite3.Database(this.dbPath, (err) => {
                if (err) {
                    console.error('Error opening enhanced database:', err);
                    reject(err);
                    return;
                }
                console.log('Connected to enhanced SQLite database');
                this.applyConnectionPragmas()
                    .then(() => this.createEnhancedTables())
                    .then(() => this.ensureCustomerResourceAccessAuditTypes())
                    .then(() => this.ensureCallJobDlqResolvedStatus())
                    .then(() => this.ensureSpekoAuditColumns())
                    .then(() => this.ensureSpekoWebhookInboxLeaseTokenColumn())
                    .then(() => this.initializeSMSTables())
                    .then(() => this.initializeEmailTables())
                    .then(() => this.initializePostCallAutomationTables())
                    .then(() => this.ensureEmailDlqColumns())
                    .then(() => this.ensureEmailQueueColumns())
                    .then(() => {
                        this.isInitialized = true;
                        console.log('✅ Enhanced database initialization complete');
                        resolve();
                    })
                    .catch(reject);
            });
        });
    }

    async createEnhancedTables() {
        const tables = [
            // Customer identities and tenant ownership. Legacy/operator records remain unassigned.
            `CREATE TABLE IF NOT EXISTS customer_users (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                display_name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                password_salt TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended')),
                email_verified_at DATETIME,
                session_version INTEGER NOT NULL DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,
            `CREATE TABLE IF NOT EXISTS customer_auth_tokens (
                token_hash TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                purpose TEXT NOT NULL CHECK(purpose IN ('email_verification', 'password_reset')),
                expires_at INTEGER NOT NULL,
                consumed_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(user_id) REFERENCES customer_users(id) ON DELETE CASCADE
            )`,
            `CREATE TABLE IF NOT EXISTS organizations (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended')),
                owner_user_id TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(owner_user_id) REFERENCES customer_users(id)
            )`,
            `CREATE TABLE IF NOT EXISTS organization_memberships (
                organization_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('owner', 'member')),
                status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended')),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY(organization_id, user_id),
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
                FOREIGN KEY(user_id) REFERENCES customer_users(id) ON DELETE CASCADE
            )`,
            `CREATE TABLE IF NOT EXISTS customer_session_revocations (
                jti TEXT PRIMARY KEY,
                expires_at INTEGER NOT NULL,
                revoked_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,
            `CREATE TABLE IF NOT EXISTS customer_agents (
                id TEXT PRIMARY KEY,
                organization_id TEXT NOT NULL,
                name TEXT NOT NULL,
                description TEXT,
                system_prompt TEXT NOT NULL,
                first_message TEXT NOT NULL,
                template_variables_json TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'active', 'archived')),
                published_version_id TEXT,
                published_at DATETIME,
                published_by TEXT,
                created_by TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
                FOREIGN KEY(created_by) REFERENCES customer_users(id)
            )`,
            `CREATE TABLE IF NOT EXISTS customer_agent_versions (
                id TEXT PRIMARY KEY,
                organization_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                version_number INTEGER NOT NULL CHECK(version_number > 0),
                name TEXT NOT NULL,
                description TEXT,
                system_prompt TEXT NOT NULL,
                first_message TEXT NOT NULL,
                template_variables_json TEXT NOT NULL DEFAULT '[]',
                created_by TEXT NOT NULL,
                rollback_of_version_id TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(agent_id, version_number),
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
                FOREIGN KEY(agent_id) REFERENCES customer_agents(id) ON DELETE RESTRICT,
                FOREIGN KEY(created_by) REFERENCES customer_users(id) ON DELETE RESTRICT
            )`,
            `CREATE TRIGGER IF NOT EXISTS customer_agent_versions_no_update
                BEFORE UPDATE ON customer_agent_versions
                BEGIN SELECT RAISE(ABORT, 'customer_agent_versions_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS customer_agent_versions_no_delete
                BEFORE DELETE ON customer_agent_versions
                BEGIN SELECT RAISE(ABORT, 'customer_agent_versions_are_immutable'); END`,
            `CREATE TABLE IF NOT EXISTS customer_agent_publications (
                id TEXT PRIMARY KEY,
                organization_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                version_id TEXT NOT NULL,
                published_by TEXT NOT NULL,
                published_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(agent_id, version_id),
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
                FOREIGN KEY(agent_id) REFERENCES customer_agents(id) ON DELETE RESTRICT,
                FOREIGN KEY(version_id) REFERENCES customer_agent_versions(id) ON DELETE RESTRICT,
                FOREIGN KEY(published_by) REFERENCES customer_users(id) ON DELETE RESTRICT
            )`,
            `CREATE TRIGGER IF NOT EXISTS customer_agent_publications_no_update
                BEFORE UPDATE ON customer_agent_publications
                BEGIN SELECT RAISE(ABORT, 'customer_agent_publications_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS customer_agent_publications_no_delete
                BEFORE DELETE ON customer_agent_publications
                BEGIN SELECT RAISE(ABORT, 'customer_agent_publications_are_immutable'); END`,
            `CREATE TABLE IF NOT EXISTS customer_agent_release_manifests (
                id TEXT PRIMARY KEY,
                organization_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                agent_version_id TEXT NOT NULL,
                manifest_digest TEXT NOT NULL,
                manifest_json TEXT NOT NULL,
                created_by TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(organization_id, agent_id, manifest_digest),
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
                FOREIGN KEY(agent_id) REFERENCES customer_agents(id) ON DELETE RESTRICT,
                FOREIGN KEY(agent_version_id) REFERENCES customer_agent_versions(id) ON DELETE RESTRICT,
                FOREIGN KEY(created_by) REFERENCES customer_users(id) ON DELETE RESTRICT
            )`,
            `CREATE TRIGGER IF NOT EXISTS customer_agent_release_manifests_no_update
                BEFORE UPDATE ON customer_agent_release_manifests
                BEGIN SELECT RAISE(ABORT, 'customer_agent_release_manifests_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS customer_agent_release_manifests_no_delete
                BEFORE DELETE ON customer_agent_release_manifests
                BEGIN SELECT RAISE(ABORT, 'customer_agent_release_manifests_are_immutable'); END`,
            `CREATE TABLE IF NOT EXISTS customer_agent_release_events (
                id TEXT PRIMARY KEY,
                organization_id TEXT NOT NULL,
                release_id TEXT NOT NULL,
                event_type TEXT NOT NULL CHECK(event_type IN ('preview_created')),
                actor_id TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
                FOREIGN KEY(release_id) REFERENCES customer_agent_release_manifests(id) ON DELETE RESTRICT,
                FOREIGN KEY(actor_id) REFERENCES customer_users(id) ON DELETE RESTRICT
            )`,
            `CREATE TABLE IF NOT EXISTS customer_resource_access_audit (
                id TEXT PRIMARY KEY,
                organization_id TEXT NOT NULL,
                actor_id TEXT NOT NULL,
                resource_type TEXT NOT NULL CHECK(resource_type IN (
                    'user', 'organization', 'organization_members',
                    'knowledge_base_collection', 'knowledge_base_documents', 'agent_knowledge_bases',
                    'agent_collection', 'agent', 'agent_versions', 'agent_releases', 'agent_release',
                    'agent_release_evaluations', 'agent_evaluations', 'agent_evaluation_summary',
                    'call_collection', 'call', 'transcript', 'recording_metadata', 'usage'
                )),
                resource_id TEXT NOT NULL,
                action TEXT NOT NULL CHECK(action = 'read'),
                request_id TEXT,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            )`,
            `CREATE INDEX IF NOT EXISTS idx_customer_resource_access_audit_org_created
                ON customer_resource_access_audit(organization_id, created_at DESC, id DESC)`,
            `CREATE TRIGGER IF NOT EXISTS customer_resource_access_audit_no_update
                BEFORE UPDATE ON customer_resource_access_audit
                BEGIN SELECT RAISE(ABORT, 'customer_resource_access_audit_is_append_only'); END`,
            `CREATE TRIGGER IF NOT EXISTS customer_resource_access_audit_no_delete
                BEFORE DELETE ON customer_resource_access_audit
                BEGIN SELECT RAISE(ABORT, 'customer_resource_access_audit_is_append_only'); END`,
            `CREATE TABLE IF NOT EXISTS customer_agent_release_approvals (
                id TEXT PRIMARY KEY,
                organization_id TEXT NOT NULL,
                release_id TEXT NOT NULL,
                manifest_digest TEXT NOT NULL,
                decision TEXT NOT NULL CHECK(decision IN ('requested', 'approved', 'rejected')),
                actor_id TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
                FOREIGN KEY(release_id) REFERENCES customer_agent_release_manifests(id) ON DELETE RESTRICT,
                FOREIGN KEY(actor_id) REFERENCES customer_users(id) ON DELETE RESTRICT
            )`,
            `CREATE INDEX IF NOT EXISTS idx_customer_agent_release_approvals_latest
                ON customer_agent_release_approvals(organization_id, release_id, created_at DESC, id DESC)`,
            `CREATE TRIGGER IF NOT EXISTS customer_agent_release_approvals_no_update
                BEFORE UPDATE ON customer_agent_release_approvals
                BEGIN SELECT RAISE(ABORT, 'customer_agent_release_approvals_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS customer_agent_release_approvals_no_delete
                BEFORE DELETE ON customer_agent_release_approvals
                BEGIN SELECT RAISE(ABORT, 'customer_agent_release_approvals_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS customer_agent_release_events_no_update
                BEFORE UPDATE ON customer_agent_release_events
                BEGIN SELECT RAISE(ABORT, 'customer_agent_release_events_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS customer_agent_release_events_no_delete
                BEFORE DELETE ON customer_agent_release_events
                BEGIN SELECT RAISE(ABORT, 'customer_agent_release_events_are_immutable'); END`,
            `CREATE TABLE IF NOT EXISTS customer_call_usage (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                organization_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                customer_agent_id TEXT NOT NULL,
                customer_agent_version_id TEXT,
                idempotency_key_hash TEXT NOT NULL,
                request_hash TEXT NOT NULL,
                call_sid TEXT NOT NULL UNIQUE,
                provider TEXT NOT NULL DEFAULT 'speko',
                status TEXT NOT NULL DEFAULT 'reserved'
                    CHECK(status IN ('reserved', 'submitted', 'uncertain', 'failed', 'completed')),
                duration_seconds INTEGER NOT NULL DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(organization_id, idempotency_key_hash),
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
                FOREIGN KEY(user_id) REFERENCES customer_users(id),
                FOREIGN KEY(customer_agent_id) REFERENCES customer_agents(id)
            )`,
            `CREATE TABLE IF NOT EXISTS customer_knowledge_bases (
                id TEXT PRIMARY KEY,
                organization_id TEXT NOT NULL,
                name TEXT NOT NULL,
                description TEXT,
                status TEXT NOT NULL DEFAULT 'active'
                    CHECK(status IN ('active', 'archived')),
                created_by TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
                FOREIGN KEY(created_by) REFERENCES customer_users(id) ON DELETE RESTRICT
            )`,
            `CREATE TABLE IF NOT EXISTS customer_agent_version_knowledge_bases (
                organization_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                agent_version_id TEXT NOT NULL,
                knowledge_base_id TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY(agent_version_id, knowledge_base_id),
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
                FOREIGN KEY(agent_id) REFERENCES customer_agents(id) ON DELETE RESTRICT,
                FOREIGN KEY(agent_version_id) REFERENCES customer_agent_versions(id) ON DELETE RESTRICT,
                FOREIGN KEY(knowledge_base_id) REFERENCES customer_knowledge_bases(id) ON DELETE RESTRICT
            )`,
            `CREATE TRIGGER IF NOT EXISTS customer_agent_version_knowledge_bases_no_update
                BEFORE UPDATE ON customer_agent_version_knowledge_bases
                BEGIN SELECT RAISE(ABORT, 'customer_agent_version_knowledge_bases_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS customer_agent_version_knowledge_bases_no_delete
                BEFORE DELETE ON customer_agent_version_knowledge_bases
                BEGIN SELECT RAISE(ABORT, 'customer_agent_version_knowledge_bases_are_immutable'); END`,
            `CREATE TABLE IF NOT EXISTS customer_knowledge_documents (
                id TEXT PRIMARY KEY,
                organization_id TEXT NOT NULL,
                knowledge_base_id TEXT NOT NULL,
                document_key TEXT NOT NULL,
                title TEXT NOT NULL,
                latest_version_number INTEGER NOT NULL DEFAULT 0 CHECK(latest_version_number >= 0),
                created_by TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(organization_id, knowledge_base_id, document_key),
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
                FOREIGN KEY(knowledge_base_id) REFERENCES customer_knowledge_bases(id) ON DELETE RESTRICT,
                FOREIGN KEY(created_by) REFERENCES customer_users(id) ON DELETE RESTRICT
            )`,
            `CREATE TABLE IF NOT EXISTS customer_knowledge_document_versions (
                id TEXT PRIMARY KEY,
                organization_id TEXT NOT NULL,
                knowledge_base_id TEXT NOT NULL,
                document_id TEXT NOT NULL,
                version_number INTEGER NOT NULL CHECK(version_number > 0),
                content_sha256 TEXT NOT NULL,
                content TEXT NOT NULL,
                processing_status TEXT NOT NULL
                    CHECK(processing_status IN ('indexed', 'failed')),
                created_by TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(document_id, version_number),
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
                FOREIGN KEY(knowledge_base_id) REFERENCES customer_knowledge_bases(id) ON DELETE RESTRICT,
                FOREIGN KEY(document_id) REFERENCES customer_knowledge_documents(id) ON DELETE RESTRICT,
                FOREIGN KEY(created_by) REFERENCES customer_users(id) ON DELETE RESTRICT
            )`,
            `CREATE TRIGGER IF NOT EXISTS customer_knowledge_document_versions_no_update
                BEFORE UPDATE ON customer_knowledge_document_versions
                BEGIN SELECT RAISE(ABORT, 'customer_knowledge_document_versions_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS customer_knowledge_document_versions_no_delete
                BEFORE DELETE ON customer_knowledge_document_versions
                BEGIN SELECT RAISE(ABORT, 'customer_knowledge_document_versions_are_immutable'); END`,
            `CREATE VIRTUAL TABLE IF NOT EXISTS customer_knowledge_fts USING fts5(
                version_id UNINDEXED,
                organization_id UNINDEXED,
                knowledge_base_id UNINDEXED,
                document_id UNINDEXED,
                title,
                content,
                tokenize='unicode61 remove_diacritics 2'
            )`,

            // Enhanced calls table with comprehensive tracking
            `CREATE TABLE IF NOT EXISTS calls (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT UNIQUE NOT NULL,
                phone_number TEXT NOT NULL,
                prompt TEXT,
                first_message TEXT,
                user_chat_id TEXT,
                status TEXT DEFAULT 'initiated',
                twilio_status TEXT,
                direction TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                started_at DATETIME,
                ended_at DATETIME,
                duration INTEGER,
                call_summary TEXT,
                ai_analysis TEXT,
                business_context TEXT,
                generated_functions TEXT,
                answered_by TEXT,
                error_code TEXT,
                error_message TEXT,
                ring_duration INTEGER,
                answer_delay INTEGER
            )`,

            // Enhanced call transcripts table with personality tracking
            `CREATE TABLE IF NOT EXISTS call_transcripts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT NOT NULL,
                speaker TEXT NOT NULL CHECK(speaker IN ('user', 'ai')),
                message TEXT NOT NULL,
                interaction_count INTEGER,
                timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
                personality_used TEXT,
                adaptation_data TEXT,
                confidence_score REAL,
                FOREIGN KEY(call_sid) REFERENCES calls(call_sid)
            )`,

            // Add backward compatibility table name
            `CREATE TABLE IF NOT EXISTS transcripts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT NOT NULL,
                speaker TEXT NOT NULL CHECK(speaker IN ('user', 'ai')),
                message TEXT NOT NULL,
                interaction_count INTEGER,
                timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
                personality_used TEXT,
                adaptation_data TEXT,
                confidence_score REAL,
                FOREIGN KEY(call_sid) REFERENCES calls(call_sid)
            )`,

            // Enhanced call states for comprehensive real-time tracking
            `CREATE TABLE IF NOT EXISTS call_states (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT NOT NULL,
                state TEXT NOT NULL,
                data TEXT,
                timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
                sequence_number INTEGER,
                FOREIGN KEY(call_sid) REFERENCES calls(call_sid)
            )`,

            `CREATE TABLE IF NOT EXISTS call_outcomes (
                call_sid TEXT PRIMARY KEY,
                script_used TEXT,
                script_version TEXT,
                profile_used TEXT,
                primary_flow TEXT,
                objective_tags TEXT,
                provider_used TEXT,
                voice_used TEXT,
                first_message_version TEXT,
                disposition TEXT,
                callback_action_created INTEGER DEFAULT 0,
                review_case_action_created INTEGER DEFAULT 0,
                secure_follow_up_action_created INTEGER DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(call_sid) REFERENCES calls(call_sid)
            )`,

            // Caller flags for inbound allow/block/spam decisions
            `CREATE TABLE IF NOT EXISTS caller_flags (
                phone_number TEXT PRIMARY KEY,
                status TEXT NOT NULL CHECK(status IN ('blocked', 'allowed', 'spam')),
                note TEXT,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_by TEXT,
                source TEXT
            )`,

            `CREATE TABLE IF NOT EXISTS custom_personas (
                slug TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                created_by TEXT,
                updated_by TEXT,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )`,

            // Digit capture events (DTMF, spoken, gather)
            `CREATE TABLE IF NOT EXISTS call_digits (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT NOT NULL,
                source TEXT NOT NULL,
                profile TEXT NOT NULL,
                digits TEXT,
                len INTEGER,
                accepted INTEGER DEFAULT 0,
                reason TEXT,
                metadata TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(call_sid) REFERENCES calls(call_sid)
            )`,

            // Call templates for outbound call presets
            `CREATE TABLE IF NOT EXISTS call_templates (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                description TEXT,
                prompt TEXT,
                first_message TEXT,
                version INTEGER DEFAULT 1,
                business_id TEXT,
                voice_model TEXT,
                speko_agent_id TEXT,
                speko_agent_version INTEGER,
                objective_tags TEXT,
                supports_payment INTEGER,
                supports_digit_capture INTEGER,
                requires_otp INTEGER DEFAULT 0,
                default_profile TEXT,
                expected_length INTEGER,
                allow_terminator INTEGER DEFAULT 0,
                terminator_char TEXT,
                payment_enabled INTEGER DEFAULT 0,
                payment_connector TEXT,
                payment_amount TEXT,
                payment_currency TEXT,
                payment_description TEXT,
                payment_policy TEXT,
                payment_start_message TEXT,
                payment_success_message TEXT,
                payment_failure_message TEXT,
                payment_retry_message TEXT,
                lifecycle_state TEXT DEFAULT 'draft',
                submitted_for_review_at DATETIME,
                reviewed_at DATETIME,
                reviewed_by TEXT,
                review_note TEXT,
                live_at DATETIME,
                live_by TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Version snapshots for call-template governance (diff/rollback)
            `CREATE TABLE IF NOT EXISTS call_template_versions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                template_id INTEGER NOT NULL,
                version INTEGER NOT NULL,
                snapshot TEXT NOT NULL,
                reason TEXT,
                created_by TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(template_id, version),
                FOREIGN KEY(template_id) REFERENCES call_templates(id) ON DELETE CASCADE
            )`,
            `CREATE TABLE IF NOT EXISTS call_template_release_evidence (
                template_id INTEGER NOT NULL,
                template_version INTEGER NOT NULL,
                evidence TEXT NOT NULL,
                actor_id TEXT,
                actor_source TEXT,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY(template_id, template_version),
                FOREIGN KEY(template_id) REFERENCES call_templates(id) ON DELETE CASCADE
            )`,
            `CREATE TABLE IF NOT EXISTS call_template_test_runs (
                run_id TEXT PRIMARY KEY,
                template_id INTEGER NOT NULL,
                template_version INTEGER NOT NULL,
                speko_agent_id TEXT,
                speko_agent_version INTEGER,
                validation_type TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('passed', 'failed')),
                required_variable_count INTEGER NOT NULL DEFAULT 0,
                missing_variable_count INTEGER NOT NULL DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(template_id) REFERENCES call_templates(id) ON DELETE CASCADE
            )`,
            `CREATE TABLE IF NOT EXISTS call_template_governance_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                template_id INTEGER NOT NULL,
                template_version INTEGER NOT NULL,
                event_type TEXT NOT NULL,
                actor_id TEXT,
                actor_source TEXT,
                details TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(template_id) REFERENCES call_templates(id) ON DELETE CASCADE
            )`,
            `CREATE TABLE IF NOT EXISTS operator_preferences (
                actor_key TEXT PRIMARY KEY,
                layout TEXT NOT NULL DEFAULT 'compact',
                transcript_turns INTEGER NOT NULL DEFAULT 3,
                notification_level TEXT NOT NULL DEFAULT 'normal',
                language TEXT NOT NULL DEFAULT 'en',
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Enhanced webhook notifications table with delivery metrics
            `CREATE TABLE IF NOT EXISTS webhook_notifications (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT NOT NULL,
                notification_type TEXT NOT NULL,
                telegram_chat_id TEXT NOT NULL,
                status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'sent', 'failed', 'retrying')),
                error_message TEXT,
                retry_count INTEGER DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                last_attempt_at DATETIME,
                next_attempt_at DATETIME,
                sent_at DATETIME,
                delivery_time_ms INTEGER,
                telegram_message_id INTEGER,
                dedupe_key TEXT,
                lock_token TEXT,
                locked_at DATETIME,
                locked_until DATETIME,
                priority TEXT DEFAULT 'normal' CHECK(priority IN ('low', 'normal', 'high', 'urgent')),
                FOREIGN KEY(call_sid) REFERENCES calls(call_sid)
            )`,

            // Notification delivery metrics for analytics - FIXED: Added UNIQUE constraint
            `CREATE TABLE IF NOT EXISTS notification_metrics (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL,
                notification_type TEXT NOT NULL,
                total_count INTEGER DEFAULT 0,
                success_count INTEGER DEFAULT 0,
                failure_count INTEGER DEFAULT 0,
                avg_delivery_time_ms REAL DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(date, notification_type)
            )`,

            // Service health monitoring logs
            `CREATE TABLE IF NOT EXISTS service_health_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                service_name TEXT NOT NULL,
                status TEXT NOT NULL,
                details TEXT,
                timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Application settings
            `CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Call performance metrics
            `CREATE TABLE IF NOT EXISTS call_metrics (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT NOT NULL,
                metric_type TEXT NOT NULL,
                metric_value REAL,
                metric_data TEXT,
                timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(call_sid) REFERENCES calls(call_sid)
            )`,

            // Durable call job queue (outbound retries, callbacks)
            `CREATE TABLE IF NOT EXISTS call_jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                job_type TEXT NOT NULL,
                payload TEXT,
                status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'completed', 'failed')),
                run_at DATETIME NOT NULL,
                attempts INTEGER DEFAULT 0,
                last_error TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                locked_at DATETIME,
                completed_at DATETIME
            )`,

            // Durable call-job dead-letter queue
            `CREATE TABLE IF NOT EXISTS call_job_dlq (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                job_id INTEGER NOT NULL UNIQUE,
                job_type TEXT NOT NULL,
                payload TEXT,
                attempts INTEGER DEFAULT 0,
                last_error TEXT,
                dead_letter_reason TEXT,
                status TEXT DEFAULT 'open' CHECK(status IN ('open', 'replayed', 'resolved')),
                replay_count INTEGER DEFAULT 0,
                last_replay_job_id INTEGER,
                replayed_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                resolved_at DATETIME
            )`,

            // Operational review cases for non-transfer escalations
            `CREATE TABLE IF NOT EXISTS review_cases (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT,
                phone_number TEXT,
                requested_action TEXT,
                reason TEXT,
                notes TEXT,
                source TEXT DEFAULT 'api',
                status TEXT DEFAULT 'open' CHECK(status IN ('open', 'in_progress', 'resolved', 'closed')),
                created_by TEXT,
                metadata TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                resolved_at DATETIME
            )`,

            // Outbound API rate-limit counters (shared coordination across app instances)
            `CREATE TABLE IF NOT EXISTS outbound_rate_limits (
                scope TEXT NOT NULL,
                actor_key TEXT NOT NULL,
                window_start INTEGER NOT NULL,
                count INTEGER NOT NULL DEFAULT 0,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (scope, actor_key)
            )`,

            `CREATE TABLE IF NOT EXISTS outbound_call_admissions (
                idempotency_key TEXT PRIMARY KEY,
                actor_key TEXT NOT NULL,
                destination_key TEXT NOT NULL,
                call_sid TEXT UNIQUE,
                status TEXT NOT NULL DEFAULT 'pending'
                    CHECK(status IN ('pending', 'active', 'completed', 'failed')),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Enhanced user sessions tracking - FIXED: Added UNIQUE constraint
            `CREATE TABLE IF NOT EXISTS user_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                telegram_chat_id TEXT NOT NULL UNIQUE,
                session_start DATETIME DEFAULT CURRENT_TIMESTAMP,
                session_end DATETIME,
                total_calls INTEGER DEFAULT 0,
                successful_calls INTEGER DEFAULT 0,
                failed_calls INTEGER DEFAULT 0,
                total_duration INTEGER DEFAULT 0,
                last_activity DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Hierarchical GPT memory (session-level summary per call)
            `CREATE TABLE IF NOT EXISTS gpt_call_memory (
                call_sid TEXT PRIMARY KEY,
                summary TEXT,
                summary_turns INTEGER DEFAULT 0,
                summary_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                metadata TEXT
            )`,

            // Long-term facts extracted from conversation
            `CREATE TABLE IF NOT EXISTS gpt_memory_facts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT NOT NULL,
                fact_key TEXT NOT NULL,
                fact_text TEXT NOT NULL,
                confidence REAL DEFAULT 0.5,
                source TEXT DEFAULT 'derived',
                last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(call_sid, fact_key)
            )`,

            // Tool audit + idempotency record
            `CREATE TABLE IF NOT EXISTS gpt_tool_audit (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT,
                trace_id TEXT,
                tool_name TEXT NOT NULL,
                idempotency_key TEXT,
                input_hash TEXT,
                request_payload TEXT,
                response_payload TEXT,
                status TEXT NOT NULL,
                error_message TEXT,
                duration_ms INTEGER,
                metadata TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Durable idempotency lock/result store for side-effect GPT tools
            `CREATE TABLE IF NOT EXISTS gpt_tool_idempotency (
                idempotency_key TEXT PRIMARY KEY,
                call_sid TEXT,
                trace_id TEXT,
                tool_name TEXT NOT NULL,
                input_hash TEXT,
                status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'ok', 'failed')),
                response_payload TEXT,
                error_message TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Durable PayPal connector state for payment links, invoices, and refunds
            `CREATE TABLE IF NOT EXISTS paypal_payment_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT,
                action TEXT NOT NULL,
                external_id TEXT NOT NULL UNIQUE,
                status TEXT,
                amount TEXT,
                currency TEXT,
                approval_url TEXT,
                idempotency_key TEXT,
                metadata TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // PayPal webhook/event idempotency ledger
            `CREATE TABLE IF NOT EXISTS paypal_payment_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                external_event_id TEXT NOT NULL UNIQUE,
                event_type TEXT,
                resource_id TEXT,
                status TEXT,
                payload TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Durable Stripe connector state for checkout sessions, invoices, and refunds
            `CREATE TABLE IF NOT EXISTS stripe_payment_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT,
                action TEXT NOT NULL,
                external_id TEXT NOT NULL UNIQUE,
                status TEXT,
                amount TEXT,
                currency TEXT,
                approval_url TEXT,
                idempotency_key TEXT,
                metadata TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Stripe webhook/event idempotency ledger
            `CREATE TABLE IF NOT EXISTS stripe_payment_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                external_event_id TEXT NOT NULL UNIQUE,
                event_type TEXT,
                resource_id TEXT,
                status TEXT,
                payload TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Durable Square connector state for checkout links, payments, orders, and refunds
            `CREATE TABLE IF NOT EXISTS square_payment_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT,
                action TEXT NOT NULL,
                external_id TEXT NOT NULL UNIQUE,
                status TEXT,
                amount TEXT,
                currency TEXT,
                approval_url TEXT,
                idempotency_key TEXT,
                metadata TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Square webhook/event idempotency ledger
            `CREATE TABLE IF NOT EXISTS square_payment_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                external_event_id TEXT NOT NULL UNIQUE,
                event_type TEXT,
                resource_id TEXT,
                status TEXT,
                payload TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Indexed related Square IDs for payment link, order, payment, and refund correlation
            `CREATE TABLE IF NOT EXISTS square_payment_session_links (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_external_id TEXT NOT NULL,
                related_type TEXT NOT NULL,
                related_id TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(related_type, related_id)
            )`,

            // Durable provider webhook idempotency guard
            `CREATE TABLE IF NOT EXISTS provider_event_idempotency (
                event_key TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                payload_hash TEXT NOT NULL,
                expires_at DATETIME NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            `CREATE TABLE IF NOT EXISTS speko_webhook_inbox (
                event_id TEXT PRIMARY KEY,
                event_type TEXT NOT NULL,
                session_id TEXT,
                request_id TEXT,
                sequence_number INTEGER,
                payload_json TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                next_attempt_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                lease_until DATETIME,
                lease_token TEXT,
                last_error_code TEXT,
                received_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                processed_at DATETIME,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            `CREATE TABLE IF NOT EXISTS provider_webhook_inbox (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                provider TEXT NOT NULL,
                account_scope TEXT NOT NULL,
                event_id TEXT NOT NULL,
                call_id TEXT,
                event_type TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                payload_hash TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                next_attempt_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                lease_until DATETIME,
                lease_token TEXT,
                last_error_code TEXT,
                received_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                processed_at DATETIME,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(provider, account_scope, event_id)
            )`,

            `CREATE TABLE IF NOT EXISTS speko_agent_release_manifests (
                id TEXT PRIMARY KEY,
                agent_id TEXT NOT NULL,
                manifest_digest TEXT NOT NULL,
                manifest_json TEXT NOT NULL,
                created_by TEXT,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(agent_id, manifest_digest)
            )`,
            `CREATE TRIGGER IF NOT EXISTS speko_agent_release_manifests_no_update
                BEFORE UPDATE ON speko_agent_release_manifests
                BEGIN SELECT RAISE(ABORT, 'speko_agent_release_manifests_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS speko_agent_release_manifests_no_delete
                BEFORE DELETE ON speko_agent_release_manifests
                BEGIN SELECT RAISE(ABORT, 'speko_agent_release_manifests_are_immutable'); END`,
            `CREATE TABLE IF NOT EXISTS speko_agent_release_events (
                id TEXT PRIMARY KEY,
                release_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                actor_id TEXT,
                details_json TEXT NOT NULL DEFAULT '{}',
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(release_id) REFERENCES speko_agent_release_manifests(id) ON DELETE RESTRICT
            )`,
            `CREATE TABLE IF NOT EXISTS speko_agent_release_approvals (
                id TEXT PRIMARY KEY,
                release_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                manifest_digest TEXT NOT NULL,
                draft_version INTEGER NOT NULL,
                dependency_fingerprint TEXT NOT NULL,
                evaluation_evidence_json TEXT NOT NULL DEFAULT '[]',
                approver_id TEXT,
                approver_source TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected', 'invalidated', 'expired')),
                rejection_reason TEXT,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(release_id) REFERENCES speko_agent_release_manifests(id) ON DELETE RESTRICT
            )`,
            `CREATE TABLE IF NOT EXISTS speko_agent_release_approval_requests (
                actor_id TEXT NOT NULL,
                request_id TEXT NOT NULL,
                request_fingerprint TEXT NOT NULL,
                approval_id TEXT NOT NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY(actor_id, request_id),
                FOREIGN KEY(approval_id) REFERENCES speko_agent_release_approvals(id) ON DELETE RESTRICT
            )`,
            `CREATE INDEX IF NOT EXISTS idx_speko_release_approval_requests_release
                ON speko_agent_release_approval_requests(approval_id, created_at DESC)`,
            `CREATE TRIGGER IF NOT EXISTS speko_agent_release_approval_requests_no_update
                BEFORE UPDATE ON speko_agent_release_approval_requests
                BEGIN SELECT RAISE(ABORT, 'speko_agent_release_approval_requests_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS speko_agent_release_approval_requests_no_delete
                BEFORE DELETE ON speko_agent_release_approval_requests
                BEGIN SELECT RAISE(ABORT, 'speko_agent_release_approval_requests_are_immutable'); END`,
            `CREATE TABLE IF NOT EXISTS speko_agent_release_operations (
                id TEXT PRIMARY KEY,
                release_id TEXT,
                agent_id TEXT NOT NULL,
                manifest_digest TEXT,
                draft_version INTEGER NOT NULL,
                actor_id TEXT,
                operation_type TEXT NOT NULL CHECK(operation_type IN ('deploy', 'rollback')),
                status TEXT NOT NULL CHECK(status IN ('requested', 'validating', 'in_progress', 'succeeded', 'failed', 'outcome_unknown', 'reconciliation_required')),
                provider_version INTEGER,
                observed_live_version INTEGER,
                error_code TEXT,
                requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                completed_at DATETIME,
                FOREIGN KEY(release_id) REFERENCES speko_agent_release_manifests(id) ON DELETE RESTRICT
            )`,
            `CREATE TABLE IF NOT EXISTS speko_agent_draft_update_operations (
                id TEXT PRIMARY KEY,
                agent_id TEXT NOT NULL,
                actor_id TEXT,
                expected_draft_version INTEGER,
                resulting_draft_version INTEGER,
                status TEXT NOT NULL CHECK(status IN ('requested', 'validating', 'in_progress', 'succeeded', 'failed', 'outcome_unknown', 'reconciliation_required')),
                error_code TEXT,
                requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                completed_at DATETIME
            )`,
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_speko_one_active_draft_update
                ON speko_agent_draft_update_operations(agent_id)
                WHERE status IN ('requested', 'validating', 'in_progress', 'outcome_unknown', 'reconciliation_required')`,
            `CREATE INDEX IF NOT EXISTS idx_speko_draft_update_history
                ON speko_agent_draft_update_operations(agent_id, requested_at DESC)`,
            `CREATE TABLE IF NOT EXISTS speko_agent_release_evaluations (
                id TEXT PRIMARY KEY,
                release_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                manifest_digest TEXT NOT NULL,
                evaluation_suite_id TEXT,
                evaluation_run_id TEXT NOT NULL,
                test_case_id TEXT NOT NULL,
                tested_version INTEGER NOT NULL,
                outcome TEXT NOT NULL CHECK(outcome IN ('passed', 'failed', 'incomplete', 'inconclusive', 'infrastructure_failure')),
                source TEXT NOT NULL CHECK(source = 'speko_simulated'),
                verification_status TEXT NOT NULL CHECK(verification_status IN ('provider_verified', 'incomplete')),
                evidence_json TEXT NOT NULL,
                actor_id TEXT,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(agent_id, manifest_digest, evaluation_run_id),
                FOREIGN KEY(release_id) REFERENCES speko_agent_release_manifests(id) ON DELETE RESTRICT
            )`,
            `CREATE INDEX IF NOT EXISTS idx_speko_release_evaluations
                ON speko_agent_release_evaluations(agent_id, release_id, tested_version, outcome)`,
            `CREATE TRIGGER IF NOT EXISTS speko_agent_release_evaluations_no_update
                BEFORE UPDATE ON speko_agent_release_evaluations
                BEGIN SELECT RAISE(ABORT, 'speko_agent_release_evaluations_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS speko_agent_release_evaluations_no_delete
                BEFORE DELETE ON speko_agent_release_evaluations
                BEGIN SELECT RAISE(ABORT, 'speko_agent_release_evaluations_are_immutable'); END`,
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_speko_release_operation_once
                ON speko_agent_release_operations(agent_id, release_id, operation_type)
                WHERE release_id IS NOT NULL`,
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_speko_one_active_release_operation
                ON speko_agent_release_operations(agent_id)
                WHERE status IN ('requested', 'validating', 'in_progress', 'outcome_unknown', 'reconciliation_required')`,
            `CREATE INDEX IF NOT EXISTS idx_speko_release_operations_status
                ON speko_agent_release_operations(agent_id, status, requested_at DESC)`,
            `CREATE INDEX IF NOT EXISTS idx_speko_release_approvals_latest
                ON speko_agent_release_approvals(agent_id, release_id, created_at DESC)`,
            `CREATE TRIGGER IF NOT EXISTS speko_agent_release_approvals_no_update
                BEFORE UPDATE ON speko_agent_release_approvals
                BEGIN SELECT RAISE(ABORT, 'speko_agent_release_approvals_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS speko_agent_release_approvals_no_delete
                BEFORE DELETE ON speko_agent_release_approvals
                BEGIN SELECT RAISE(ABORT, 'speko_agent_release_approvals_are_immutable'); END`,
            `CREATE INDEX IF NOT EXISTS idx_speko_agent_release_events
                ON speko_agent_release_events(agent_id, release_id, created_at DESC)`,
            `CREATE TRIGGER IF NOT EXISTS speko_agent_release_events_no_update
                BEFORE UPDATE ON speko_agent_release_events
                BEGIN SELECT RAISE(ABORT, 'speko_agent_release_events_are_immutable'); END`,
            `CREATE TRIGGER IF NOT EXISTS speko_agent_release_events_no_delete
                BEFORE DELETE ON speko_agent_release_events
                BEGIN SELECT RAISE(ABORT, 'speko_agent_release_events_are_immutable'); END`,
            `CREATE INDEX IF NOT EXISTS idx_speko_webhook_inbox_pending
                ON speko_webhook_inbox(status, next_attempt_at, received_at)`,
            `CREATE INDEX IF NOT EXISTS idx_speko_webhook_inbox_session_sequence
                ON speko_webhook_inbox(session_id, sequence_number)`,
            `CREATE INDEX IF NOT EXISTS idx_provider_webhook_inbox_pending
                ON provider_webhook_inbox(status, next_attempt_at, received_at)`,
            `CREATE INDEX IF NOT EXISTS idx_provider_webhook_inbox_call_order
                ON provider_webhook_inbox(provider, account_scope, call_id, id, status)`,

            `CREATE TABLE IF NOT EXISTS speko_call_sequences (
                call_sid TEXT PRIMARY KEY,
                sequence_number INTEGER NOT NULL,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            `CREATE TABLE IF NOT EXISTS speko_call_sequence_claims (
                call_sid TEXT PRIMARY KEY,
                sequence_number INTEGER NOT NULL,
                event_key TEXT NOT NULL,
                lease_until DATETIME NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            `CREATE TABLE IF NOT EXISTS speko_reconciliation_leases (
                call_sid TEXT PRIMARY KEY,
                lease_until DATETIME NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            `CREATE TABLE IF NOT EXISTS speko_human_calls (
                call_id TEXT PRIMARY KEY,
                direction TEXT,
                status TEXT,
                broker_id TEXT,
                answered_at TEXT,
                ended_at TEXT,
                end_reason TEXT,
                latest_event_at TEXT,
                latest_event_id TEXT,
                created_at TEXT,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            `CREATE TABLE IF NOT EXISTS speko_human_call_legs (
                control_id TEXT PRIMARY KEY,
                call_id TEXT NOT NULL,
                kind TEXT,
                direction TEXT,
                status TEXT,
                broker_id TEXT,
                muted INTEGER,
                on_hold INTEGER,
                answered_at TEXT,
                ended_at TEXT,
                end_reason TEXT,
                latest_event_at TEXT,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            `CREATE INDEX IF NOT EXISTS idx_speko_human_legs_call_id
                ON speko_human_call_legs(call_id)`,

            `CREATE TABLE IF NOT EXISTS speko_human_broker_owners (
                broker_id TEXT PRIMARY KEY,
                telegram_user_id TEXT NOT NULL UNIQUE,
                assigned_by TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            `CREATE TABLE IF NOT EXISTS speko_human_call_events (
                event_id TEXT PRIMARY KEY,
                call_id TEXT NOT NULL,
                control_id TEXT,
                event_type TEXT NOT NULL,
                occurred_at TEXT,
                source TEXT NOT NULL,
                safe_details TEXT,
                received_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            `CREATE INDEX IF NOT EXISTS idx_speko_human_events_call_id
                ON speko_human_call_events(call_id, occurred_at)`,

            `CREATE TABLE IF NOT EXISTS speko_human_call_control_audit (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                operation TEXT NOT NULL,
                call_id TEXT,
                control_id TEXT,
                scope_id TEXT,
                status TEXT NOT NULL CHECK(status IN ('started','succeeded','failed')),
                error_code TEXT,
                actor_hint TEXT,
                actor_source TEXT NOT NULL DEFAULT 'shared_admin_token',
                request_id TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                completed_at DATETIME
            )`,

            `CREATE INDEX IF NOT EXISTS idx_speko_human_control_audit_created
                ON speko_human_call_control_audit(created_at)`,

            // Outbound call idempotency guard (provider-agnostic)
            `CREATE TABLE IF NOT EXISTS outbound_call_idempotency (
                idempotency_key TEXT PRIMARY KEY,
                provider TEXT NOT NULL,
                request_hash TEXT,
                call_sid TEXT,
                status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'completed', 'failed')),
                response_payload TEXT,
                error_message TEXT,
                outcome_uncertain INTEGER NOT NULL DEFAULT 0,
                uncertainty_code TEXT,
                uncertain_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            `CREATE TABLE IF NOT EXISTS outbound_call_attempt_leases (
                idempotency_key TEXT PRIMARY KEY,
                lease_until DATETIME NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Durable idempotency lock/result store for call-script mutations
            `CREATE TABLE IF NOT EXISTS call_script_mutation_idempotency (
                idempotency_key TEXT PRIMARY KEY,
                fingerprint TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'done')),
                response_status INTEGER,
                response_body TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Durable Vonage UUID -> call SID mapping for restart-safe reconciliation
            `CREATE TABLE IF NOT EXISTS vonage_call_mappings (
                vonage_uuid TEXT PRIMARY KEY,
                call_sid TEXT NOT NULL,
                source TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Persisted runtime snapshot for active calls
            `CREATE TABLE IF NOT EXISTS call_runtime_state (
                call_sid TEXT PRIMARY KEY,
                provider TEXT,
                interaction_count INTEGER DEFAULT 0,
                flow_state TEXT,
                call_mode TEXT,
                digit_capture_active INTEGER DEFAULT 0,
                snapshot TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Post-call QA scorecards (single latest report per call_sid)
            `CREATE TABLE IF NOT EXISTS call_quality_reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                call_sid TEXT NOT NULL UNIQUE,
                profile TEXT,
                status TEXT NOT NULL,
                score INTEGER,
                passed INTEGER DEFAULT 0,
                shadow_mode INTEGER DEFAULT 1,
                model_version TEXT,
                transcript_turns INTEGER DEFAULT 0,
                user_turns INTEGER DEFAULT 0,
                ai_turns INTEGER DEFAULT 0,
                duration_seconds INTEGER DEFAULT 0,
                findings TEXT,
                metrics TEXT,
                recommendations TEXT,
                evaluated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(call_sid) REFERENCES calls(call_sid)
            )`,
            `CREATE TABLE IF NOT EXISTS call_quality_evaluation_runs (
                id TEXT PRIMARY KEY,
                call_sid TEXT NOT NULL,
                organization_id TEXT,
                agent_id TEXT,
                agent_revision_id TEXT,
                evaluation_type TEXT NOT NULL DEFAULT 'post_call_qa'
                    CHECK(evaluation_type = 'post_call_qa'),
                status TEXT NOT NULL
                    CHECK(status IN ('running', 'scored', 'insufficient_transcript', 'skipped', 'failed')),
                score INTEGER,
                passed INTEGER NOT NULL DEFAULT 0,
                shadow_mode INTEGER NOT NULL DEFAULT 1,
                profile TEXT,
                rubric_version TEXT,
                metrics TEXT NOT NULL DEFAULT '{}',
                findings TEXT NOT NULL DEFAULT '[]',
                recommendations TEXT NOT NULL DEFAULT '[]',
                error_code TEXT,
                started_at DATETIME NOT NULL,
                completed_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(call_sid) REFERENCES calls(call_sid),
                FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
                FOREIGN KEY(agent_id) REFERENCES customer_agents(id) ON DELETE RESTRICT,
                FOREIGN KEY(agent_revision_id) REFERENCES customer_agent_versions(id) ON DELETE RESTRICT
            )`,

        ];

        for (const table of tables) {
            await new Promise((resolve, reject) => {
                this.db.run(table, (err) => {
                    if (err) {
                        console.error('Error creating enhanced table:', err);
                        reject(err);
                    } else {
                        resolve();
                    }
                });
            });
        }

        await this.ensureCustomerUserColumns();
        await this.ensureOutboundCallIdempotencyColumns();

        await this.ensureCallColumns([
            'digit_summary', 'digit_count', 'last_otp', 'last_otp_masked', 'direction',
            'organization_id', 'customer_agent_id', 'customer_agent_version_id',
        ]);
        await this.ensureCustomerAgentVersionColumns();
        await this.ensureCustomerAgentPublishColumns();
        await this.ensureTemplateColumns([
            'version',
            'objective_tags',
            'supports_payment',
            'supports_digit_capture',
            'requires_otp',
            'default_profile',
            'speko_agent_id',
            'speko_agent_version',
            'expected_length',
            'allow_terminator',
            'terminator_char',
            'payment_enabled',
            'payment_connector',
            'payment_amount',
            'payment_currency',
            'payment_description',
            'payment_policy',
            'payment_start_message',
            'payment_success_message',
            'payment_failure_message',
            'payment_retry_message',
            'lifecycle_state',
            'submitted_for_review_at',
            'reviewed_at',
            'reviewed_by',
            'review_note',
            'live_at',
            'live_by'
        ]);
        await this.ensureNotificationColumns([
            'last_attempt_at',
            'next_attempt_at',
            'dedupe_key',
            'lock_token',
            'locked_at',
            'locked_until',
        ]);
        await this.ensureCallQualityReportColumns(['profile']);

        // Create comprehensive indexes for optimal performance
        const indexes = [
            // Call indexes
            'CREATE INDEX IF NOT EXISTS idx_calls_call_sid ON calls(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_calls_user_chat_id ON calls(user_chat_id)',
            'CREATE INDEX IF NOT EXISTS idx_calls_status ON calls(status)',
            'CREATE INDEX IF NOT EXISTS idx_calls_created_at ON calls(created_at)',
            'CREATE INDEX IF NOT EXISTS idx_calls_twilio_status ON calls(twilio_status)',
            'CREATE INDEX IF NOT EXISTS idx_calls_direction ON calls(direction)',
            'CREATE INDEX IF NOT EXISTS idx_calls_phone_number ON calls(phone_number)',
            'CREATE INDEX IF NOT EXISTS idx_calls_organization_created ON calls(organization_id, created_at)',
            'CREATE INDEX IF NOT EXISTS idx_customer_call_usage_org_created ON customer_call_usage(organization_id, created_at)',
            'CREATE INDEX IF NOT EXISTS idx_customer_knowledge_bases_org_status ON customer_knowledge_bases(organization_id, status, created_at DESC)',
            'CREATE INDEX IF NOT EXISTS idx_customer_agent_version_knowledge_bases_agent ON customer_agent_version_knowledge_bases(organization_id, agent_id, agent_version_id)',
            'CREATE INDEX IF NOT EXISTS idx_customer_knowledge_documents_base ON customer_knowledge_documents(organization_id, knowledge_base_id, updated_at DESC)',
            'CREATE INDEX IF NOT EXISTS idx_customer_knowledge_document_versions_doc ON customer_knowledge_document_versions(organization_id, document_id, version_number DESC)',
            'CREATE INDEX IF NOT EXISTS idx_customer_agents_organization ON customer_agents(organization_id, status, created_at)',
            'CREATE INDEX IF NOT EXISTS idx_customer_agents_organization_name ON customer_agents(organization_id, status, name COLLATE NOCASE)',
            'CREATE INDEX IF NOT EXISTS idx_customer_agent_versions_org_agent ON customer_agent_versions(organization_id, agent_id, version_number DESC)',
            'CREATE INDEX IF NOT EXISTS idx_customer_agent_publications_org_agent ON customer_agent_publications(organization_id, agent_id, published_at DESC)',
            'CREATE INDEX IF NOT EXISTS idx_organization_memberships_user ON organization_memberships(user_id, status)',
            'CREATE INDEX IF NOT EXISTS idx_customer_session_revocations_expiry ON customer_session_revocations(expires_at)',
            'CREATE INDEX IF NOT EXISTS idx_customer_auth_tokens_user_purpose ON customer_auth_tokens(user_id, purpose, expires_at)',
            
            // Transcript indexes for both table names
            'CREATE INDEX IF NOT EXISTS idx_transcripts_call_sid ON call_transcripts(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_transcripts_timestamp ON call_transcripts(timestamp)',
            'CREATE INDEX IF NOT EXISTS idx_call_transcripts_call_sid_timestamp ON call_transcripts(call_sid, timestamp DESC)',
            'CREATE INDEX IF NOT EXISTS idx_transcripts_speaker ON call_transcripts(speaker)',
            'CREATE INDEX IF NOT EXISTS idx_transcripts_personality ON call_transcripts(personality_used)',
            'CREATE INDEX IF NOT EXISTS idx_legacy_transcripts_call_sid ON transcripts(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_legacy_transcripts_timestamp ON transcripts(timestamp)',
            'CREATE INDEX IF NOT EXISTS idx_legacy_transcripts_call_sid_timestamp ON transcripts(call_sid, timestamp DESC)',
            'CREATE INDEX IF NOT EXISTS idx_legacy_transcripts_speaker ON transcripts(speaker)',
            
            // State indexes
            'CREATE INDEX IF NOT EXISTS idx_states_call_sid ON call_states(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_states_timestamp ON call_states(timestamp)',
            'CREATE INDEX IF NOT EXISTS idx_call_states_call_sid_sequence ON call_states(call_sid, sequence_number DESC, id DESC)',
            'CREATE INDEX IF NOT EXISTS idx_states_state ON call_states(state)',
            'CREATE INDEX IF NOT EXISTS idx_call_outcomes_primary_flow ON call_outcomes(primary_flow)',
            'CREATE INDEX IF NOT EXISTS idx_call_outcomes_disposition ON call_outcomes(disposition)',
            'CREATE INDEX IF NOT EXISTS idx_call_outcomes_updated_at ON call_outcomes(updated_at)',
            'CREATE INDEX IF NOT EXISTS idx_caller_flags_status ON caller_flags(status)',
            'CREATE INDEX IF NOT EXISTS idx_call_digits_call_sid ON call_digits(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_call_digits_profile ON call_digits(profile)',
            'CREATE INDEX IF NOT EXISTS idx_call_digits_created_at ON call_digits(created_at)',
            'CREATE INDEX IF NOT EXISTS idx_call_templates_name ON call_templates(name)',
            'CREATE INDEX IF NOT EXISTS idx_call_templates_lifecycle_state ON call_templates(lifecycle_state)',
            'CREATE INDEX IF NOT EXISTS idx_call_template_versions_template_version ON call_template_versions(template_id, version)',
            'CREATE INDEX IF NOT EXISTS idx_call_template_test_runs_template_version ON call_template_test_runs(template_id, template_version, created_at)',
            'CREATE INDEX IF NOT EXISTS idx_call_template_governance_events_template_created ON call_template_governance_events(template_id, created_at)',
            'CREATE INDEX IF NOT EXISTS idx_operator_preferences_updated ON operator_preferences(updated_at)',
            
            // Notification indexes
            'CREATE INDEX IF NOT EXISTS idx_notifications_status ON webhook_notifications(status)',
            'CREATE INDEX IF NOT EXISTS idx_notifications_call_sid ON webhook_notifications(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_notifications_type ON webhook_notifications(notification_type)',
            'CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON webhook_notifications(created_at)',
            'CREATE INDEX IF NOT EXISTS idx_notifications_chat_id ON webhook_notifications(telegram_chat_id)',
            'CREATE INDEX IF NOT EXISTS idx_notifications_priority ON webhook_notifications(priority)',
            'CREATE INDEX IF NOT EXISTS idx_notifications_next_attempt ON webhook_notifications(next_attempt_at)',
            'CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe_key ON webhook_notifications(dedupe_key) WHERE dedupe_key IS NOT NULL',
            'CREATE INDEX IF NOT EXISTS idx_notifications_locked_until ON webhook_notifications(locked_until)',
            'CREATE INDEX IF NOT EXISTS idx_notifications_error_message ON webhook_notifications(error_message)',
            
            // Metrics indexes
            'CREATE INDEX IF NOT EXISTS idx_metrics_date ON notification_metrics(date)',
            'CREATE INDEX IF NOT EXISTS idx_metrics_type ON notification_metrics(notification_type)',
            'CREATE INDEX IF NOT EXISTS idx_call_metrics_call_sid ON call_metrics(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_call_metrics_type ON call_metrics(metric_type)',
            'CREATE INDEX IF NOT EXISTS idx_call_jobs_status ON call_jobs(status)',
            'CREATE INDEX IF NOT EXISTS idx_call_jobs_run_at ON call_jobs(run_at)',
            'CREATE INDEX IF NOT EXISTS idx_call_job_dlq_status ON call_job_dlq(status)',
            'CREATE INDEX IF NOT EXISTS idx_call_job_dlq_created_at ON call_job_dlq(created_at)',
            'CREATE INDEX IF NOT EXISTS idx_outbound_rate_limits_updated_at ON outbound_rate_limits(updated_at)',
            'CREATE INDEX IF NOT EXISTS idx_outbound_call_admissions_actor_created ON outbound_call_admissions(actor_key, created_at)',
            'CREATE INDEX IF NOT EXISTS idx_outbound_call_admissions_destination_created ON outbound_call_admissions(destination_key, created_at)',
            'CREATE INDEX IF NOT EXISTS idx_outbound_call_admissions_call_sid ON outbound_call_admissions(call_sid)',
            
            // Health indexes
            'CREATE INDEX IF NOT EXISTS idx_health_service ON service_health_logs(service_name)',
            'CREATE INDEX IF NOT EXISTS idx_health_timestamp ON service_health_logs(timestamp)',
            'CREATE INDEX IF NOT EXISTS idx_health_status ON service_health_logs(status)',
            
            // Session indexes
            'CREATE INDEX IF NOT EXISTS idx_sessions_chat_id ON user_sessions(telegram_chat_id)',
            'CREATE INDEX IF NOT EXISTS idx_sessions_start ON user_sessions(session_start)',
            'CREATE INDEX IF NOT EXISTS idx_sessions_activity ON user_sessions(last_activity)',
            'CREATE INDEX IF NOT EXISTS idx_gpt_call_memory_updated ON gpt_call_memory(summary_updated_at)',
            'CREATE INDEX IF NOT EXISTS idx_gpt_memory_facts_call_sid ON gpt_memory_facts(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_gpt_memory_facts_last_seen ON gpt_memory_facts(last_seen_at)',
            'CREATE INDEX IF NOT EXISTS idx_gpt_tool_audit_call_sid ON gpt_tool_audit(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_gpt_tool_audit_idempotency ON gpt_tool_audit(idempotency_key)',
            'CREATE INDEX IF NOT EXISTS idx_gpt_tool_audit_created ON gpt_tool_audit(created_at)',
            'CREATE INDEX IF NOT EXISTS idx_gpt_tool_idem_status ON gpt_tool_idempotency(status)',
            'CREATE INDEX IF NOT EXISTS idx_gpt_tool_idem_updated ON gpt_tool_idempotency(updated_at)',
            'CREATE INDEX IF NOT EXISTS idx_paypal_payment_sessions_call_sid ON paypal_payment_sessions(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_paypal_payment_sessions_status ON paypal_payment_sessions(status)',
            'CREATE INDEX IF NOT EXISTS idx_paypal_payment_sessions_updated ON paypal_payment_sessions(updated_at)',
            'CREATE INDEX IF NOT EXISTS idx_paypal_payment_events_type ON paypal_payment_events(event_type)',
            'CREATE INDEX IF NOT EXISTS idx_paypal_payment_events_resource ON paypal_payment_events(resource_id)',
            'CREATE INDEX IF NOT EXISTS idx_stripe_payment_sessions_call_sid ON stripe_payment_sessions(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_stripe_payment_sessions_status ON stripe_payment_sessions(status)',
            'CREATE INDEX IF NOT EXISTS idx_stripe_payment_sessions_updated ON stripe_payment_sessions(updated_at)',
            'CREATE INDEX IF NOT EXISTS idx_stripe_payment_events_type ON stripe_payment_events(event_type)',
            'CREATE INDEX IF NOT EXISTS idx_stripe_payment_events_resource ON stripe_payment_events(resource_id)',
            'CREATE INDEX IF NOT EXISTS idx_square_payment_sessions_call_sid ON square_payment_sessions(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_square_payment_sessions_status ON square_payment_sessions(status)',
            'CREATE INDEX IF NOT EXISTS idx_square_payment_sessions_updated ON square_payment_sessions(updated_at)',
            'CREATE INDEX IF NOT EXISTS idx_square_payment_events_type ON square_payment_events(event_type)',
            'CREATE INDEX IF NOT EXISTS idx_square_payment_events_resource ON square_payment_events(resource_id)',
            'CREATE INDEX IF NOT EXISTS idx_square_payment_session_links_session ON square_payment_session_links(session_external_id)',
            'CREATE INDEX IF NOT EXISTS idx_square_payment_session_links_related ON square_payment_session_links(related_id)',
            'CREATE INDEX IF NOT EXISTS idx_provider_event_idem_source ON provider_event_idempotency(source)',
            'CREATE INDEX IF NOT EXISTS idx_provider_event_idem_expires ON provider_event_idempotency(expires_at)',
            'CREATE INDEX IF NOT EXISTS idx_outbound_call_idem_provider ON outbound_call_idempotency(provider)',
            'CREATE INDEX IF NOT EXISTS idx_outbound_call_idem_status ON outbound_call_idempotency(status)',
            'CREATE INDEX IF NOT EXISTS idx_outbound_call_idem_updated ON outbound_call_idempotency(updated_at)',
            'CREATE INDEX IF NOT EXISTS idx_outbound_call_idem_uncertain ON outbound_call_idempotency(outcome_uncertain, uncertain_at)',
            'CREATE INDEX IF NOT EXISTS idx_call_script_mutation_idem_status ON call_script_mutation_idempotency(status)',
            'CREATE INDEX IF NOT EXISTS idx_call_script_mutation_idem_updated ON call_script_mutation_idempotency(updated_at)',
            'CREATE INDEX IF NOT EXISTS idx_vonage_call_map_call_sid ON vonage_call_mappings(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_vonage_call_map_updated ON vonage_call_mappings(updated_at)',
            'CREATE INDEX IF NOT EXISTS idx_call_runtime_state_updated ON call_runtime_state(updated_at)',
            'CREATE INDEX IF NOT EXISTS idx_call_quality_reports_call_sid ON call_quality_reports(call_sid)',
            'CREATE INDEX IF NOT EXISTS idx_call_quality_reports_status ON call_quality_reports(status)',
            'CREATE INDEX IF NOT EXISTS idx_call_quality_reports_updated_at ON call_quality_reports(updated_at)',
            'CREATE INDEX IF NOT EXISTS idx_call_quality_eval_runs_call_started ON call_quality_evaluation_runs(call_sid, started_at DESC)',
            'CREATE INDEX IF NOT EXISTS idx_call_quality_eval_runs_org_agent_started ON call_quality_evaluation_runs(organization_id, agent_id, started_at DESC)',
            'CREATE INDEX IF NOT EXISTS idx_call_quality_eval_runs_revision_started ON call_quality_evaluation_runs(agent_revision_id, started_at DESC)',
        ];

        for (const index of indexes) {
            await new Promise((resolve, reject) => {
                this.db.run(index, (err) => {
                    if (err && !err.message.includes('already exists')) {
                        console.error('Error creating enhanced index:', err);
                        reject(err);
                    } else {
                        resolve();
                    }
                });
            });
        }

        console.log('✅ Enhanced database tables and indexes created successfully');
    }

    async ensureSpekoAuditColumns() {
        const columns = await new Promise((resolve, reject) => this.db.all(
            'PRAGMA table_info(speko_human_call_control_audit)',
            (err, rows) => err ? reject(err) : resolve(rows || []),
        ));
        if (columns.some((row) => row.name === 'scope_id')) return;
        await new Promise((resolve, reject) => this.db.run(
            'ALTER TABLE speko_human_call_control_audit ADD COLUMN scope_id TEXT',
            (err) => err ? reject(err) : resolve(),
        ));
    }

    async ensureSpekoWebhookInboxLeaseTokenColumn() {
        const columns = await new Promise((resolve, reject) => this.db.all(
            'PRAGMA table_info(speko_webhook_inbox)',
            (err, rows) => err ? reject(err) : resolve(rows || []),
        ));
        if (columns.some((row) => row.name === 'lease_token')) return;
        await new Promise((resolve, reject) => this.db.run(
            'ALTER TABLE speko_webhook_inbox ADD COLUMN lease_token TEXT',
            (err) => err ? reject(err) : resolve(),
        ));
    }

    async ensureCallJobDlqResolvedStatus() {
        const row = await new Promise((resolve, reject) => this.db.get(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'call_job_dlq'",
            (err, result) => err ? reject(err) : resolve(result || null),
        ));
        if (!row?.sql || /'resolved'/.test(row.sql)) return;
        const run = (sql) => new Promise((resolve, reject) => this.db.run(sql, (err) => err ? reject(err) : resolve()));
        let started = false;
        try {
            await run('BEGIN IMMEDIATE');
            started = true;
            await run('ALTER TABLE call_job_dlq RENAME TO call_job_dlq_legacy');
            await run(`CREATE TABLE call_job_dlq (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                job_id INTEGER NOT NULL UNIQUE,
                job_type TEXT NOT NULL,
                payload TEXT,
                attempts INTEGER DEFAULT 0,
                last_error TEXT,
                dead_letter_reason TEXT,
                status TEXT DEFAULT 'open' CHECK(status IN ('open', 'replayed', 'resolved')),
                replay_count INTEGER DEFAULT 0,
                last_replay_job_id INTEGER,
                replayed_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                resolved_at DATETIME
            )`);
            await run(`INSERT INTO call_job_dlq (
                id, job_id, job_type, payload, attempts, last_error, dead_letter_reason,
                status, replay_count, last_replay_job_id, replayed_at, created_at, updated_at
            ) SELECT id, job_id, job_type, payload, attempts, last_error, dead_letter_reason,
                     status, replay_count, last_replay_job_id, replayed_at, created_at, updated_at
              FROM call_job_dlq_legacy`);
            await run('DROP TABLE call_job_dlq_legacy');
            await run('CREATE INDEX IF NOT EXISTS idx_call_job_dlq_status ON call_job_dlq(status)');
            await run('CREATE INDEX IF NOT EXISTS idx_call_job_dlq_created_at ON call_job_dlq(created_at)');
            await run('COMMIT');
            started = false;
        } catch (error) {
            if (started) await run('ROLLBACK').catch(() => {});
            throw error;
        }
    }

    async ensureOutboundCallIdempotencyColumns() {
        const existing = await new Promise((resolve, reject) => {
            this.db.all('PRAGMA table_info(outbound_call_idempotency)', (err, rows) => {
                if (err) reject(err);
                else resolve(rows || []);
            });
        });
        const existingNames = new Set(existing.map((row) => row.name));
        for (const [name, definition] of [
            ['outcome_uncertain', 'INTEGER NOT NULL DEFAULT 0'],
            ['uncertainty_code', 'TEXT'],
            ['uncertain_at', 'DATETIME'],
        ]) {
            if (existingNames.has(name)) continue;
            await new Promise((resolve, reject) => {
                this.db.run(`ALTER TABLE outbound_call_idempotency ADD COLUMN ${name} ${definition}`, (error) => {
                    if (error) reject(error);
                    else resolve();
                });
            });
        }
    }

    async ensureCallColumns(columns = []) {
        if (!columns.length) return;
        const existing = await new Promise((resolve, reject) => {
            this.db.all('PRAGMA table_info(calls)', (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });

        const existingNames = new Set(existing.map((row) => row.name));
        const addColumn = (name, definition) => {
            return new Promise((resolve, reject) => {
                this.db.run(`ALTER TABLE calls ADD COLUMN ${name} ${definition}`, (err) => {
                    if (err) {
                        if (String(err.message || '').includes('duplicate')) {
                            resolve();
                        } else {
                            reject(err);
                        }
                    } else {
                        resolve();
                    }
                });
            });
        };

        for (const column of columns) {
            if (existingNames.has(column)) continue;
            if (column === 'digit_summary') {
                await addColumn('digit_summary', 'TEXT');
            } else if (column === 'digit_count') {
                await addColumn('digit_count', 'INTEGER DEFAULT 0');
            } else if (column === 'last_otp') {
                await addColumn('last_otp', 'TEXT');
            } else if (column === 'last_otp_masked') {
                await addColumn('last_otp_masked', 'TEXT');
            } else if (column === 'direction') {
                await addColumn('direction', 'TEXT');
            } else if (column === 'organization_id') {
                await addColumn('organization_id', 'TEXT');
            } else if (column === 'customer_agent_id') {
                await addColumn('customer_agent_id', 'TEXT');
            } else if (column === 'customer_agent_version_id') {
                await addColumn('customer_agent_version_id', 'TEXT');
            }
        }
    }

    async ensureCustomerAgentVersionColumns() {
        const existing = await new Promise((resolve, reject) => {
            this.db.all('PRAGMA table_info(customer_call_usage)', (error, rows) => {
                if (error) reject(error);
                else resolve(rows || []);
            });
        });
        if (!existing.some((column) => column.name === 'customer_agent_version_id')) {
            await new Promise((resolve, reject) => {
                this.db.run('ALTER TABLE customer_call_usage ADD COLUMN customer_agent_version_id TEXT', (error) => error ? reject(error) : resolve());
            });
        }

        for (const [tableName, columnName] of [
            ['customer_agents', 'template_variables_json'],
            ['customer_agent_versions', 'template_variables_json'],
        ]) {
            const columns = await new Promise((resolve, reject) => {
                this.db.all(`PRAGMA table_info(${tableName})`, (error, rows) => error ? reject(error) : resolve(rows || []));
            });
            if (columns.some((column) => column.name === columnName)) continue;
            await new Promise((resolve, reject) => {
                this.db.run(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} TEXT NOT NULL DEFAULT '[]'`, (error) => error ? reject(error) : resolve());
            });
        }

        // Existing mutable agents get a truthful baseline snapshot only. Historical edits and
        // historical calls are not reconstructed; the latter remain unversioned (NULL).
        await new Promise((resolve, reject) => {
            this.db.run(`
                INSERT OR IGNORE INTO customer_agent_versions (
                    id, organization_id, agent_id, version_number, name, description,
                    system_prompt, first_message, template_variables_json, created_by, created_at
                )
                SELECT lower(hex(randomblob(16))), a.organization_id, a.id, 1,
                    a.name, a.description, a.system_prompt, a.first_message, a.template_variables_json, a.created_by,
                    COALESCE(a.updated_at, a.created_at, CURRENT_TIMESTAMP)
                FROM customer_agents a
                WHERE NOT EXISTS (
                    SELECT 1 FROM customer_agent_versions v WHERE v.agent_id = a.id
                )
            `, (error) => error ? reject(error) : resolve());
        });
    }

    async ensureCustomerAgentPublishColumns() {
        const existing = await new Promise((resolve, reject) => {
            this.db.all('PRAGMA table_info(customer_agents)', (error, rows) => {
                if (error) reject(error);
                else resolve(rows || []);
            });
        });
        const names = new Set(existing.map((column) => column.name));
        const additions = [
            ['published_version_id', 'TEXT'],
            ['published_at', 'DATETIME'],
            ['published_by', 'TEXT'],
        ];
        for (const [name, type] of additions) {
            if (names.has(name)) continue;
            await new Promise((resolve, reject) => {
                this.db.run(`ALTER TABLE customer_agents ADD COLUMN ${name} ${type}`, (error) => error ? reject(error) : resolve());
            });
        }
    }

    async ensureCustomerUserColumns() {
        const existing = await new Promise((resolve, reject) => {
            this.db.all('PRAGMA table_info(customer_users)', (error, rows) => {
                if (error) reject(error);
                else resolve(rows || []);
            });
        });
        const names = new Set(existing.map((row) => row.name));
        const additions = [
            ['email_verified_at', 'DATETIME'],
            ['session_version', 'INTEGER NOT NULL DEFAULT 0'],
        ];
        for (const [name, definition] of additions) {
            if (names.has(name)) continue;
            await new Promise((resolve, reject) => {
                this.db.run(`ALTER TABLE customer_users ADD COLUMN ${name} ${definition}`, (error) => {
                    if (error && !String(error.message || '').includes('duplicate')) reject(error);
                    else resolve();
                });
            });
        }
    }

    async ensureCustomerResourceAccessAuditTypes() {
        const table = await new Promise((resolve, reject) => {
            this.db.get(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'customer_resource_access_audit'",
                (error, row) => error ? reject(error) : resolve(row || null),
            );
        });
        if (!table?.sql || table.sql.includes("'knowledge_base_collection'")) return;
        const run = (sql) => new Promise((resolve, reject) => {
            this.db.run(sql, (error) => error ? reject(error) : resolve());
        });
        try {
            await run('BEGIN IMMEDIATE');
            await run('DROP TRIGGER IF EXISTS customer_resource_access_audit_no_update');
            await run('DROP TRIGGER IF EXISTS customer_resource_access_audit_no_delete');
            await run('DROP INDEX IF EXISTS idx_customer_resource_access_audit_org_created');
            await run('ALTER TABLE customer_resource_access_audit RENAME TO customer_resource_access_audit_legacy');
            await run(`CREATE TABLE customer_resource_access_audit (
                id TEXT PRIMARY KEY,
                organization_id TEXT NOT NULL,
                actor_id TEXT NOT NULL,
                resource_type TEXT NOT NULL CHECK(resource_type IN (
                    'user', 'organization', 'organization_members',
                    'knowledge_base_collection', 'knowledge_base_documents', 'agent_knowledge_bases',
                    'agent_collection', 'agent', 'agent_versions', 'agent_releases', 'agent_release',
                    'agent_release_evaluations', 'agent_evaluations', 'agent_evaluation_summary',
                    'call_collection', 'call', 'transcript', 'recording_metadata', 'usage'
                )),
                resource_id TEXT NOT NULL,
                action TEXT NOT NULL CHECK(action = 'read'),
                request_id TEXT,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            )`);
            await run(`INSERT INTO customer_resource_access_audit (
                id, organization_id, actor_id, resource_type, resource_id, action, request_id, created_at
            ) SELECT id, organization_id, actor_id, resource_type, resource_id, action, request_id, created_at
              FROM customer_resource_access_audit_legacy`);
            await run('DROP TABLE customer_resource_access_audit_legacy');
            await run(`CREATE INDEX idx_customer_resource_access_audit_org_created
                ON customer_resource_access_audit(organization_id, created_at DESC, id DESC)`);
            await run(`CREATE TRIGGER customer_resource_access_audit_no_update
                BEFORE UPDATE ON customer_resource_access_audit
                BEGIN SELECT RAISE(ABORT, 'customer_resource_access_audit_is_append_only'); END`);
            await run(`CREATE TRIGGER customer_resource_access_audit_no_delete
                BEFORE DELETE ON customer_resource_access_audit
                BEGIN SELECT RAISE(ABORT, 'customer_resource_access_audit_is_append_only'); END`);
            await run('COMMIT');
        } catch (error) {
            await run('ROLLBACK').catch(() => {});
            throw error;
        }
    }

    async ensureTemplateColumns(columns = []) {
        if (!columns.length) return;
        const existing = await new Promise((resolve, reject) => {
            this.db.all('PRAGMA table_info(call_templates)', (err, rows) => {
                if (err) reject(err);
                else resolve(rows || []);
            });
        });
        const existingNames = new Set(existing.map((row) => row.name));
        const addColumn = (name, definition) => new Promise((resolve, reject) => {
            this.db.run(`ALTER TABLE call_templates ADD COLUMN ${name} ${definition}`, (err) => {
                if (err) {
                    if (String(err.message || '').includes('duplicate')) resolve();
                    else reject(err);
                } else resolve();
            });
        });
        for (const column of columns) {
            if (existingNames.has(column)) continue;
            if (column === 'version') {
                await addColumn('version', 'INTEGER DEFAULT 1');
            } else if (column === 'objective_tags') {
                await addColumn('objective_tags', 'TEXT');
            } else if (column === 'speko_agent_id') {
                await addColumn('speko_agent_id', 'TEXT');
            } else if (column === 'speko_agent_version') {
                await addColumn('speko_agent_version', 'INTEGER');
            } else if (column === 'supports_payment') {
                await addColumn('supports_payment', 'INTEGER');
            } else if (column === 'supports_digit_capture') {
                await addColumn('supports_digit_capture', 'INTEGER');
            } else if (column === 'requires_otp') {
                await addColumn('requires_otp', 'INTEGER DEFAULT 0');
            } else if (column === 'default_profile') {
                await addColumn('default_profile', 'TEXT');
            } else if (column === 'expected_length') {
                await addColumn('expected_length', 'INTEGER');
            } else if (column === 'allow_terminator') {
                await addColumn('allow_terminator', 'INTEGER DEFAULT 0');
            } else if (column === 'terminator_char') {
                await addColumn('terminator_char', 'TEXT');
            } else if (column === 'payment_enabled') {
                await addColumn('payment_enabled', 'INTEGER DEFAULT 0');
            } else if (column === 'payment_connector') {
                await addColumn('payment_connector', 'TEXT');
            } else if (column === 'payment_amount') {
                await addColumn('payment_amount', 'TEXT');
            } else if (column === 'payment_currency') {
                await addColumn('payment_currency', 'TEXT');
            } else if (column === 'payment_description') {
                await addColumn('payment_description', 'TEXT');
            } else if (column === 'payment_policy') {
                await addColumn('payment_policy', 'TEXT');
            } else if (column === 'payment_start_message') {
                await addColumn('payment_start_message', 'TEXT');
            } else if (column === 'payment_success_message') {
                await addColumn('payment_success_message', 'TEXT');
            } else if (column === 'payment_failure_message') {
                await addColumn('payment_failure_message', 'TEXT');
            } else if (column === 'payment_retry_message') {
                await addColumn('payment_retry_message', 'TEXT');
            } else if (column === 'lifecycle_state') {
                await addColumn('lifecycle_state', "TEXT DEFAULT 'draft'");
            } else if (column === 'submitted_for_review_at') {
                await addColumn('submitted_for_review_at', 'DATETIME');
            } else if (column === 'reviewed_at') {
                await addColumn('reviewed_at', 'DATETIME');
            } else if (column === 'reviewed_by') {
                await addColumn('reviewed_by', 'TEXT');
            } else if (column === 'review_note') {
                await addColumn('review_note', 'TEXT');
            } else if (column === 'live_at') {
                await addColumn('live_at', 'DATETIME');
            } else if (column === 'live_by') {
                await addColumn('live_by', 'TEXT');
            }
        }
    }

    // Enhanced call creation with comprehensive metadata
    async createCall(callData) {
        const { 
            call_sid, 
            phone_number, 
            prompt, 
            first_message, 
            user_chat_id, 
            business_context = null,
            generated_functions = null,
            direction = null,
            status = 'initiated',
            organization_id = null,
            customer_agent_id = null,
            customer_agent_version_id = null,
        } = callData;
        
        return new Promise((resolve, reject) => {
            const stmt = this.db.prepare(`
                INSERT INTO calls (
                    call_sid, phone_number, prompt, first_message, 
                    user_chat_id, status, business_context, generated_functions, direction,
                    organization_id, customer_agent_id, customer_agent_version_id
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            
            stmt.run([
                call_sid, 
                phone_number, 
                prompt, 
                first_message, 
                user_chat_id, 
                status,
                business_context,
                generated_functions,
                direction,
                organization_id,
                customer_agent_id,
                customer_agent_version_id,
            ], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.lastID);
                }
            });
            stmt.finalize();
        });
    }

    async reserveCustomerCallUsage(payload = {}) {
        const organizationId = String(payload.organization_id || '').trim();
        const userId = String(payload.user_id || '').trim();
        const customerAgentId = String(payload.customer_agent_id || '').trim();
        const customerAgentVersionId = String(payload.customer_agent_version_id || '').trim() || null;
        const idempotencyKeyHash = String(payload.idempotency_key_hash || '').trim();
        const requestHash = String(payload.request_hash || '').trim();
        const callSid = String(payload.call_sid || '').trim();
        const dailyLimit = Number(payload.daily_limit);
        if (
            !organizationId || !userId || !customerAgentId ||
            !/^[a-f0-9]{64}$/i.test(idempotencyKeyHash) ||
            !/^[a-f0-9]{64}$/i.test(requestHash) ||
            !/^speko_[a-f0-9]{32}$/i.test(callSid) ||
            !Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 20
        ) {
            throw new Error('customer_call_usage_reservation_invalid');
        }

        const database = this;
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT OR IGNORE INTO customer_call_usage (
                    organization_id, user_id, customer_agent_id,
                    customer_agent_version_id, idempotency_key_hash, request_hash, call_sid, provider, status
                )
                SELECT ?, ?, ?, ?, ?, ?, ?, 'speko', 'reserved'
                WHERE (
                    SELECT COUNT(*) FROM customer_call_usage
                    WHERE organization_id = ?
                      AND created_at >= datetime('now', 'start of day')
                ) < ?
            `;
            this.db.run(sql, [
                organizationId,
                userId,
                customerAgentId,
                customerAgentVersionId,
                idempotencyKeyHash,
                requestHash,
                callSid,
                organizationId,
                dailyLimit,
            ], function onReservation(insertError) {
                if (insertError) return reject(insertError);
                const reserved = (this.changes || 0) > 0;
                database.db.get(`
                    SELECT * FROM customer_call_usage
                    WHERE organization_id = ? AND idempotency_key_hash = ?
                    LIMIT 1
                `, [organizationId, idempotencyKeyHash], (lookupError, row) => {
                    if (lookupError) return reject(lookupError);
                    resolve({
                        reserved,
                        row: row || null,
                        limitReached: !row,
                    });
                });
            });
        });
    }

    async getCustomerCallUsage(organizationId, idempotencyKeyHash) {
        const normalizedOrganizationId = String(organizationId || '').trim();
        const normalizedKeyHash = String(idempotencyKeyHash || '').trim();
        if (!normalizedOrganizationId || !/^[a-f0-9]{64}$/i.test(normalizedKeyHash)) return null;
        return new Promise((resolve, reject) => {
            this.db.get(`
                SELECT * FROM customer_call_usage
                WHERE organization_id = ? AND idempotency_key_hash = ?
                LIMIT 1
            `, [normalizedOrganizationId, normalizedKeyHash], (error, row) => {
                if (error) reject(error);
                else resolve(row || null);
            });
        });
    }

    async updateCustomerCallUsageStatus(organizationId, idempotencyKeyHash, status) {
        const normalizedOrganizationId = String(organizationId || '').trim();
        const normalizedKeyHash = String(idempotencyKeyHash || '').trim();
        const allowedStatuses = new Set(['reserved', 'submitted', 'uncertain', 'failed', 'completed']);
        const normalizedStatus = String(status || '').trim().toLowerCase();
        if (!normalizedOrganizationId || !/^[a-f0-9]{64}$/i.test(normalizedKeyHash) || !allowedStatuses.has(normalizedStatus)) {
            throw new Error('customer_call_usage_update_invalid');
        }
        return new Promise((resolve, reject) => {
            this.db.run(`
                UPDATE customer_call_usage
                SET status = ?, updated_at = CURRENT_TIMESTAMP
                WHERE organization_id = ? AND idempotency_key_hash = ?
                  AND (
                    status = ? OR
                    (status = 'reserved' AND ? IN ('submitted', 'uncertain', 'failed')) OR
                    (status = 'uncertain' AND ? IN ('submitted', 'failed')) OR
                    (status = 'submitted' AND ? = 'uncertain')
                  )
            `, [
                normalizedStatus,
                normalizedOrganizationId,
                normalizedKeyHash,
                normalizedStatus,
                normalizedStatus,
                normalizedStatus,
                normalizedStatus,
            ], function(error) {
                if (error) reject(error);
                else resolve(this.changes || 0);
            });
        });
    }

    async updateCustomerCallUsageForCall(callSid, callStatus, durationSeconds = null) {
        const normalizedCallSid = String(callSid || '').trim();
        const normalizedStatus = String(callStatus || '').trim().toLowerCase().replace(/_/g, '-');
        if (!normalizedCallSid) return 0;
        const usageStatus = normalizedStatus === 'completed'
            ? 'completed'
            : ['failed', 'busy', 'no-answer', 'voicemail', 'canceled', 'cancelled'].includes(normalizedStatus)
                ? 'failed'
                : null;
        const duration = durationSeconds !== null && durationSeconds !== undefined && durationSeconds !== '' && Number.isFinite(Number(durationSeconds))
            ? Math.max(0, Math.min(86400, Math.floor(Number(durationSeconds))))
            : null;
        if (!usageStatus && duration === null) return 0;
        const database = this;
        return new Promise((resolve, reject) => {
            this.db.run(`
                UPDATE customer_call_usage
                SET status = CASE
                        WHEN ? = 'completed' THEN 'completed'
                        WHEN ? = 'failed' AND status != 'completed' THEN 'failed'
                        ELSE status
                    END,
                    duration_seconds = COALESCE(?, duration_seconds),
                    updated_at = CURRENT_TIMESTAMP
                WHERE call_sid = ? AND (
                    (? = 'completed' AND status != 'completed') OR
                    (? = 'failed' AND status NOT IN ('failed', 'completed')) OR
                    (? IS NOT NULL AND duration_seconds != ?)
                )
            `, [
                usageStatus,
                usageStatus,
                duration,
                normalizedCallSid,
                usageStatus,
                usageStatus,
                duration,
                duration,
            ], function(error) {
                if (error) return reject(error);
                const changes = this.changes || 0;
                if (!changes) return resolve(0);
                database.db.get(
                    'SELECT status, duration_seconds FROM customer_call_usage WHERE call_sid = ? LIMIT 1',
                    [normalizedCallSid],
                    (lookupError, row) => {
                        if (lookupError) return reject(lookupError);
                        const timelineData = {};
                        if (row?.status) timelineData.status = row.status;
                        if (row && Number.isFinite(Number(row.duration_seconds))) {
                            timelineData.duration_seconds = Number(row.duration_seconds);
                        }
                        database.updateCallState(normalizedCallSid, 'usage_updated', timelineData)
                            .then(() => resolve(changes))
                            .catch((timelineError) => {
                                console.error('Customer call usage timeline persistence failed:', {
                                    code: timelineError?.code || 'call_state_persistence_failed',
                                });
                                resolve(changes);
                            });
                    },
                );
            });
        });
    }

    async ensureNotificationColumns(columns = []) {
        if (!columns.length) return;
        const existing = await new Promise((resolve, reject) => {
            this.db.all('PRAGMA table_info(webhook_notifications)', (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
        const existingNames = new Set(existing.map((row) => row.name));
        const addColumn = (name, definition) => new Promise((resolve, reject) => {
            this.db.run(`ALTER TABLE webhook_notifications ADD COLUMN ${name} ${definition}`, (err) => {
                if (err) {
                    if (String(err.message || '').includes('duplicate')) resolve();
                    else reject(err);
                } else {
                    resolve();
                }
            });
        });

        for (const column of columns) {
            if (existingNames.has(column)) continue;
            if (column === 'last_attempt_at') {
                await addColumn('last_attempt_at', 'DATETIME');
            } else if (column === 'next_attempt_at') {
                await addColumn('next_attempt_at', 'DATETIME');
            } else if (column === 'dedupe_key') {
                await addColumn('dedupe_key', 'TEXT');
            } else if (column === 'lock_token') {
                await addColumn('lock_token', 'TEXT');
            } else if (column === 'locked_at') {
                await addColumn('locked_at', 'DATETIME');
            } else if (column === 'locked_until') {
                await addColumn('locked_until', 'DATETIME');
            }
        }
    }

    async ensureCallQualityReportColumns(columns = []) {
        if (!columns.length) return;
        const existing = await new Promise((resolve, reject) => {
            this.db.all('PRAGMA table_info(call_quality_reports)', (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
        const existingNames = new Set(existing.map((row) => row.name));
        const addColumn = (name, definition) => new Promise((resolve, reject) => {
            this.db.run(`ALTER TABLE call_quality_reports ADD COLUMN ${name} ${definition}`, (err) => {
                if (err) {
                    if (String(err.message || '').includes('duplicate')) resolve();
                    else reject(err);
                } else {
                    resolve();
                }
            });
        });
        for (const column of columns) {
            if (existingNames.has(column)) continue;
            if (column === 'profile') {
                await addColumn('profile', 'TEXT');
            }
        }
    }

    // Enhanced status update with comprehensive tracking
    async updateCallStatus(call_sid, status, additionalData = {}) {
        const database = this;
        return new Promise((resolve, reject) => {
            const normalizedStatus = normalizeCallStatusForDb(status);
            const nextStatusRank = getCallStatusRank(normalizedStatus);
            const allowTerminalUpgrade = additionalData.allow_terminal_upgrade === true
                || additionalData.allowTerminalUpgrade === true;
            const currentStatusExpr = "LOWER(REPLACE(COALESCE(status, ''), '_', '-'))";
            const currentRankExpr = `
                CASE ${currentStatusExpr}
                    WHEN 'queued' THEN 0
                    WHEN 'initiated' THEN 1
                    WHEN 'ringing' THEN 2
                    WHEN 'answered' THEN 3
                    WHEN 'in-progress' THEN 4
                    WHEN 'completed' THEN 5
                    WHEN 'voicemail' THEN 6
                    WHEN 'busy' THEN 7
                    WHEN 'no-answer' THEN 8
                    WHEN 'failed' THEN 9
                    WHEN 'canceled' THEN 10
                    ELSE -1
                END
            `;
            const allowStatusTransitionExpr = `
                (
                    status IS NULL
                    OR TRIM(status) = ''
                    OR ${currentStatusExpr} = ?
                    OR (
                        ${currentStatusExpr} IN ('voicemail', 'busy', 'no-answer', 'failed', 'canceled')
                        AND ? = 1
                        AND ? = 'completed'
                    )
                    OR (
                        ${currentStatusExpr} NOT IN ('completed', 'voicemail', 'busy', 'no-answer', 'failed', 'canceled')
                        AND (
                            ${currentRankExpr} = -1
                            OR ? = -1
                            OR ? >= ${currentRankExpr}
                        )
                    )
                )
            `;

            let updateFields = [`status = CASE WHEN ${allowStatusTransitionExpr} THEN ? ELSE status END`];
            let values = [
                normalizedStatus,
                allowTerminalUpgrade ? 1 : 0,
                normalizedStatus,
                nextStatusRank,
                nextStatusRank,
                status,
            ];

            // Handle all possible additional data fields
            const fieldMappings = {
                'started_at': 'started_at',
                'ended_at': 'ended_at', 
                'duration': 'duration',
                'call_summary': 'call_summary',
                'ai_analysis': 'ai_analysis',
                'twilio_status': 'twilio_status',
                'answered_by': 'answered_by',
                'error_code': 'error_code',
                'error_message': 'error_message',
                'ring_duration': 'ring_duration',
                'answer_delay': 'answer_delay',
                'digit_summary': 'digit_summary',
                'digit_count': 'digit_count',
                'last_otp': 'last_otp',
                'last_otp_masked': 'last_otp_masked'
            };

            Object.entries(fieldMappings).forEach(([key, field]) => {
                if (additionalData[key] !== undefined) {
                    // Keep metadata from the same event ordering as `status`.
                    // SQLite evaluates these CASE expressions against the row
                    // before the UPDATE, so each field sees the same transition
                    // decision as the status assignment above.
                    updateFields.push(`${field} = CASE WHEN ${allowStatusTransitionExpr} THEN ? ELSE ${field} END`);
                    values.push(
                        normalizedStatus,
                        allowTerminalUpgrade ? 1 : 0,
                        normalizedStatus,
                        nextStatusRank,
                        nextStatusRank,
                        additionalData[key],
                    );
                }
            });

            values.push(call_sid);

            const sql = `UPDATE calls SET ${updateFields.join(', ')} WHERE call_sid = ?`;
            
            this.db.run(sql, values, function(err) {
                if (err) {
                    reject(err);
                } else {
                    const changes = this.changes;
                    database.updateCustomerCallUsageForCall(
                        call_sid,
                        normalizedStatus,
                        additionalData.duration,
                    ).then(() => resolve(changes)).catch(reject);
                }
            });
        });
    }

    // Enhanced call state tracking
    async updateCallState(call_sid, state, data = null) {
        return new Promise((resolve, reject) => {
            const stmt = this.db.prepare(`
                INSERT INTO call_states (call_sid, state, data, sequence_number)
                VALUES (?, ?, ?, (
                    SELECT COALESCE(MAX(sequence_number), 0) + 1 
                    FROM call_states 
                    WHERE call_sid = ?
                ))
            `);
            
            stmt.run([call_sid, state, data ? JSON.stringify(data) : null, call_sid], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.lastID);
                }
            });
            stmt.finalize();
        });
    }

    async getLatestCallState(call_sid, state) {
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT data
                FROM call_states
                WHERE call_sid = ? AND state = ?
                ORDER BY sequence_number DESC
                LIMIT 1
            `;
            this.db.get(sql, [call_sid, state], (err, row) => {
                if (err) {
                    reject(err);
                } else if (!row?.data) {
                    resolve(null);
                } else {
                    try {
                        resolve(JSON.parse(row.data));
                    } catch (parseError) {
                        resolve(null);
                    }
                }
            });
        });
    }

    async setCallDisposition(call_sid, disposition, metadata = {}) {
        const normalizedCallSid = String(call_sid || '').trim();
        if (!normalizedCallSid) {
            throw new Error('call_sid is required');
        }

        const normalizedDisposition = normalizeCallDispositionForDb(disposition);
        if (!isValidCallDisposition(normalizedDisposition)) {
            throw new Error(`Unsupported call disposition: ${disposition}`);
        }

        const details =
            metadata && typeof metadata === 'object' && !Array.isArray(metadata)
                ? { ...metadata }
                : {};
        const payload = {
            ...details,
            disposition: normalizedDisposition,
        };

        await this.updateCallState(normalizedCallSid, CALL_DISPOSITION_STATE, payload);
        await this.upsertCallOutcome({
            call_sid: normalizedCallSid,
            disposition: normalizedDisposition,
        });
        return payload;
    }

    async getLatestCallDisposition(call_sid) {
        const dispositions = await this.getLatestCallDispositions([call_sid]);
        const normalizedCallSid = String(call_sid || '').trim();
        return dispositions[normalizedCallSid] || null;
    }

    async getLatestCallDispositions(callSids = []) {
        const normalizedCallSids = [...new Set(
            (Array.isArray(callSids) ? callSids : [])
                .map((value) => String(value || '').trim())
                .filter(Boolean),
        )];
        if (!normalizedCallSids.length) {
            return {};
        }

        return new Promise((resolve, reject) => {
            const placeholders = normalizedCallSids.map(() => '?').join(', ');
            const sql = `
                SELECT cs.call_sid, cs.data, cs.timestamp
                FROM call_states cs
                INNER JOIN (
                    SELECT call_sid, MAX(sequence_number) AS max_sequence_number
                    FROM call_states
                    WHERE state = ? AND call_sid IN (${placeholders})
                    GROUP BY call_sid
                ) latest
                    ON latest.call_sid = cs.call_sid
                   AND latest.max_sequence_number = cs.sequence_number
                WHERE cs.state = ?
            `;
            this.db.all(
                sql,
                [CALL_DISPOSITION_STATE, ...normalizedCallSids, CALL_DISPOSITION_STATE],
                (err, rows) => {
                    if (err) {
                        reject(err);
                        return;
                    }

                    const dispositions = {};
                    (rows || []).forEach((row) => {
                        const parsed = parseDispositionStateRow(row);
                        if (!parsed?.disposition || !row?.call_sid) return;
                        dispositions[row.call_sid] = parsed;
                    });
                    resolve(dispositions);
                },
            );
        });
    }

    async attachLatestCallDispositions(calls = []) {
        const rows = Array.isArray(calls) ? calls : [];
        if (!rows.length) {
            return [];
        }

        const dispositions = await this.getLatestCallDispositions(
            rows.map((row) => row?.call_sid),
        );

        return rows.map((row) => {
            const disposition = row?.call_sid ? dispositions[row.call_sid] : null;
            if (!disposition) return row;
            return {
                ...row,
                call_disposition: disposition.disposition,
                call_disposition_data: disposition,
                call_disposition_updated_at: disposition.updated_at || null,
            };
        });
    }

    async getCallStates(call_sid, options = {}) {
        if (!call_sid) return [];
        const limit = Math.max(1, Math.min(Number(options.limit) || 20, 100));
        const offset = Math.max(0, Math.min(Number(options.offset) || 0, 1000000));
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT id, state, data, timestamp, sequence_number
                FROM call_states
                WHERE call_sid = ?
                ORDER BY sequence_number DESC, id DESC
                LIMIT ? OFFSET ?
            `;
            this.db.all(sql, [call_sid, limit, offset], (err, rows) => {
                if (err) {
                    reject(err);
                    return;
                }
                const parsed = (rows || []).map((row) => {
                    let data = row.data;
                    if (typeof data === 'string' && data) {
                        try {
                            data = JSON.parse(data);
                        } catch (_) {
                            // leave as string
                        }
                    }
                    return {
                        id: row.id,
                        state: row.state,
                        data,
                        timestamp: row.timestamp,
                        sequence_number: row.sequence_number
                    };
                });
                resolve(parsed);
            });
        });
    }

    async getCallStatesAfter(call_sid, after = 0, limit = 100) {
        if (!call_sid) return [];
        const safeAfter = Number.isFinite(Number(after)) ? Number(after) : 0;
        const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 200));
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT state, data, timestamp, sequence_number
                FROM call_states
                WHERE call_sid = ? AND sequence_number > ?
                ORDER BY sequence_number ASC
                LIMIT ?
            `;
            this.db.all(sql, [call_sid, safeAfter, safeLimit], (err, rows) => {
                if (err) {
                    reject(err);
                    return;
                }
                const parsed = (rows || []).map((row) => {
                    let data = row.data;
                    if (typeof data === 'string' && data) {
                        try {
                            data = JSON.parse(data);
                        } catch (_) {
                            // leave as string
                        }
                    }
                    return {
                        state: row.state,
                        data,
                        timestamp: row.timestamp,
                        sequence_number: row.sequence_number
                    };
                });
                resolve(parsed);
            });
        });
    }

    async listStalePaymentSessions(options = {}) {
        const olderThanSeconds = Number.isFinite(Number(options.olderThanSeconds))
            ? Math.max(60, Math.floor(Number(options.olderThanSeconds)))
            : 240;
        const limit = Number.isFinite(Number(options.limit))
            ? Math.max(1, Math.min(100, Math.floor(Number(options.limit))))
            : 20;

        return new Promise((resolve, reject) => {
            const sql = `
                WITH payment_markers AS (
                    SELECT
                        cs.call_sid AS call_sid,
                        MAX(CASE
                            WHEN cs.state IN ('payment_session_requested', 'payment_session_started')
                            THEN cs.sequence_number
                            ELSE NULL
                        END) AS active_seq,
                        MAX(CASE
                            WHEN cs.state IN ('payment_session_completed', 'payment_session_failed')
                            THEN cs.sequence_number
                            ELSE NULL
                        END) AS terminal_seq,
                        MAX(CASE
                            WHEN cs.state IN ('payment_session_requested', 'payment_session_started')
                            THEN cs.timestamp
                            ELSE NULL
                        END) AS active_at
                    FROM call_states cs
                    GROUP BY cs.call_sid
                )
                SELECT
                    pm.call_sid,
                    pm.active_seq,
                    pm.terminal_seq,
                    pm.active_at,
                    c.status AS call_status,
                    c.direction AS call_direction,
                    c.phone_number AS phone_number
                FROM payment_markers pm
                LEFT JOIN calls c ON c.call_sid = pm.call_sid
                WHERE pm.active_seq IS NOT NULL
                  AND (pm.terminal_seq IS NULL OR pm.terminal_seq < pm.active_seq)
                  AND pm.active_at <= datetime('now', '-' || ? || ' seconds')
                ORDER BY pm.active_at ASC
                LIMIT ?
            `;
            this.db.all(sql, [olderThanSeconds, limit], (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
    }

    async getPaymentFunnelAnalytics(options = {}) {
        const hours = Number.isFinite(Number(options.hours))
            ? Math.max(1, Math.min(24 * 90, Math.floor(Number(options.hours))))
            : 24 * 7;
        const limit = Number.isFinite(Number(options.limit))
            ? Math.max(1, Math.min(250, Math.floor(Number(options.limit))))
            : 100;

        return new Promise((resolve, reject) => {
            const sql = `
                WITH created AS (
                    SELECT
                        cs.call_sid AS call_sid,
                        CASE
                            WHEN json_extract(cs.data, '$.payment_enabled') IN (1, '1', 'true', 'TRUE') THEN 1
                            ELSE 0
                        END AS payment_enabled,
                        json_extract(cs.data, '$.script_id') AS script_id,
                        COALESCE(json_extract(cs.data, '$.script_version'), 1) AS script_version,
                        json_extract(cs.data, '$.provider') AS provider,
                        cs.timestamp AS created_at
                    FROM call_states cs
                    WHERE cs.state = 'call_created'
                      AND cs.timestamp >= datetime('now', '-' || ? || ' hours')
                ),
                grouped AS (
                    SELECT
                        c.call_sid AS call_sid,
                        c.payment_enabled AS payment_enabled,
                        c.script_id AS script_id,
                        c.script_version AS script_version,
                        c.provider AS provider,
                        MAX(CASE WHEN s.state = 'payment_session_requested' THEN 1 ELSE 0 END) AS requested,
                        MAX(CASE WHEN s.state = 'payment_session_started' THEN 1 ELSE 0 END) AS capture_started,
                        MAX(CASE WHEN s.state = 'payment_session_completed' THEN 1 ELSE 0 END) AS completed,
                        MAX(CASE WHEN s.state IN ('payment_session_failed', 'payment_session_reconciled', 'payment_session_start_failed') THEN 1 ELSE 0 END) AS failed
                    FROM created c
                    LEFT JOIN call_states s ON s.call_sid = c.call_sid
                    GROUP BY c.call_sid
                )
                SELECT
                    script_id,
                    script_version,
                    provider,
                    COUNT(*) AS calls_total,
                    SUM(payment_enabled) AS offered,
                    SUM(requested) AS requested,
                    SUM(capture_started) AS capture_started,
                    SUM(completed) AS completed,
                    SUM(failed) AS failed
                FROM grouped
                GROUP BY script_id, script_version, provider
                ORDER BY completed DESC, offered DESC, calls_total DESC
                LIMIT ?
            `;
            this.db.all(sql, [hours, limit], (err, rows) => {
                if (err) {
                    reject(err);
                    return;
                }
                resolve(rows || []);
            });
        });
    }

    async getCallTemplateOutcomeAnalytics(templateId, options = {}) {
        const hours = Number.isFinite(Number(options.hours))
            ? Math.max(1, Math.min(24 * 90, Math.floor(Number(options.hours))))
            : 24 * 30;

        return new Promise((resolve, reject) => {
            const sql = `
                WITH created AS (
                    SELECT
                        cs.call_sid,
                        MAX(CASE WHEN json_valid(cs.data)
                            THEN CAST(json_extract(cs.data, '$.script_id') AS TEXT)
                            ELSE NULL END) AS script_id,
                        MAX(CASE WHEN json_valid(cs.data)
                            THEN CAST(COALESCE(json_extract(cs.data, '$.script_version'), 1) AS INTEGER)
                            ELSE NULL END) AS script_version,
                        MAX(CASE WHEN json_valid(cs.data)
                            THEN CAST(json_extract(cs.data, '$.speko_agent_id') AS TEXT)
                            ELSE NULL END) AS speko_agent_id,
                        MAX(CASE WHEN json_valid(cs.data)
                            THEN CAST(json_extract(cs.data, '$.speko_agent_version') AS TEXT)
                            ELSE NULL END) AS speko_agent_version,
                        MIN(cs.timestamp) AS created_at
                    FROM call_states cs
                    WHERE cs.state = 'call_created'
                      AND cs.timestamp >= datetime('now', '-' || ? || ' hours')
                    GROUP BY cs.call_sid
                )
                SELECT
                    created.script_id,
                    created.script_version,
                    date(created.created_at) AS day,
                    COALESCE(o.disposition, 'unclassified') AS disposition,
                    COUNT(*) AS calls_total,
                    SUM(CASE WHEN lower(COALESCE(c.status, '')) = 'completed' THEN 1 ELSE 0 END) AS completed,
                    SUM(CASE WHEN lower(COALESCE(c.status, '')) IN ('failed', 'busy', 'no-answer', 'voicemail', 'canceled') THEN 1 ELSE 0 END) AS unsuccessful,
                    SUM(CASE WHEN lower(COALESCE(c.status, '')) NOT IN ('completed', 'failed', 'busy', 'no-answer', 'voicemail', 'canceled') THEN 1 ELSE 0 END) AS other_status,
                    SUM(CASE WHEN o.call_sid IS NOT NULL AND o.disposition IS NOT NULL THEN 1 ELSE 0 END) AS calls_with_disposition,
                    AVG(CASE WHEN c.duration >= 0 THEN c.duration ELSE NULL END) AS average_duration_seconds,
                    SUM(CASE WHEN c.duration >= 0 THEN 1 ELSE 0 END) AS duration_count,
                    SUM(CASE WHEN created.speko_agent_id IS NULL OR created.speko_agent_version IS NULL THEN 1 ELSE 0 END) AS calls_missing_agent_version
                FROM created
                LEFT JOIN calls c ON c.call_sid = created.call_sid
                LEFT JOIN call_outcomes o ON o.call_sid = created.call_sid
                WHERE created.script_id = ?
                GROUP BY
                    created.script_id,
                    created.script_version,
                    date(created.created_at),
                    COALESCE(o.disposition, 'unclassified')
                ORDER BY created.script_version DESC, day DESC, calls_total DESC
            `;
            this.db.all(sql, [hours, String(templateId)], (err, rows) => {
                if (err) {
                    reject(err);
                    return;
                }
                resolve(rows || []);
            });
        });
    }

    async getCallerFlag(phone_number) {
        if (!phone_number) return null;
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT phone_number, status, note, updated_at, updated_by, source
                FROM caller_flags
                WHERE phone_number = ?
                LIMIT 1
            `;
            this.db.get(sql, [phone_number], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row || null);
                }
            });
        });
    }

    async setCallerFlag(phone_number, status, meta = {}) {
        if (!phone_number || !status) return null;
        const note = meta.note || null;
        const updatedBy = meta.updated_by || meta.updatedBy || null;
        const source = meta.source || null;
        const updatedAt = new Date().toISOString();
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO caller_flags (phone_number, status, note, updated_at, updated_by, source)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(phone_number) DO UPDATE SET
                    status = excluded.status,
                    note = excluded.note,
                    updated_at = excluded.updated_at,
                    updated_by = excluded.updated_by,
                    source = excluded.source
            `;
            this.db.run(sql, [phone_number, status, note, updatedAt, updatedBy, source], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ phone_number, status, note, updated_at: updatedAt, updated_by: updatedBy, source });
                }
            });
        });
    }

    async clearCallerFlag(phone_number) {
        if (!phone_number) return 0;
        return new Promise((resolve, reject) => {
            this.db.run('DELETE FROM caller_flags WHERE phone_number = ?', [phone_number], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes);
                }
            });
        });
    }

    async listCallerFlags(filters = {}) {
        const status = filters.status || null;
        const limit = Number.isFinite(Number(filters.limit)) ? Math.max(1, Math.min(500, Number(filters.limit))) : 100;
        const sql = status
            ? `SELECT phone_number, status, note, updated_at, updated_by, source FROM caller_flags WHERE status = ? ORDER BY updated_at DESC LIMIT ?`
            : `SELECT phone_number, status, note, updated_at, updated_by, source FROM caller_flags ORDER BY updated_at DESC LIMIT ?`;
        const params = status ? [status, limit] : [limit];
        return new Promise((resolve, reject) => {
            this.db.all(sql, params, (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
    }

    async listCustomPersonas() {
        return new Promise((resolve, reject) => {
            this.db.all(
                'SELECT slug, payload, created_by, updated_by, created_at, updated_at FROM custom_personas ORDER BY updated_at DESC, slug ASC',
                [],
                (err, rows) => {
                    if (err) return reject(err);
                    const personas = (rows || []).map((row) => {
                        let payload = {};
                        try { payload = JSON.parse(row.payload) || {}; } catch (_) {}
                        return { ...payload, slug: row.slug, created_by: row.created_by, updated_by: row.updated_by, created_at: row.created_at, updated_at: row.updated_at };
                    });
                    resolve(personas);
                },
            );
        });
    }

    async createCustomPersona(persona, actorId = null) {
        const slug = String(persona?.slug || '').trim();
        const now = new Date().toISOString();
        const payload = { ...persona, slug };
        return new Promise((resolve, reject) => {
            this.db.run(
                'INSERT INTO custom_personas (slug, payload, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
                [slug, JSON.stringify(payload), actorId, actorId, now, now],
                (err) => {
                    if (err) return reject(err);
                    resolve({ ...payload, created_by: actorId, updated_by: actorId, created_at: now, updated_at: now });
                },
            );
        });
    }

    async updateCustomPersona(slug, updates, actorId = null) {
        const current = await new Promise((resolve, reject) => {
            this.db.get('SELECT payload, created_by, updated_by, created_at FROM custom_personas WHERE slug = ?', [slug], (err, row) => {
                if (err) return reject(err);
                resolve(row || null);
            });
        });
        if (!current) return null;
        let payload = {};
        try { payload = JSON.parse(current.payload) || {}; } catch (_) {}
        const next = { ...payload, ...updates, slug };
        const now = new Date().toISOString();
        return new Promise((resolve, reject) => {
            this.db.run(
                'UPDATE custom_personas SET payload = ?, updated_by = ?, updated_at = ? WHERE slug = ?',
                [JSON.stringify(next), actorId, now, slug],
                function onUpdate(err) {
                    if (err) return reject(err);
                    if (!this.changes) return resolve(null);
                    resolve({ ...next, created_by: current.created_by, updated_by: actorId, created_at: current.created_at, updated_at: now });
                },
            );
        });
    }

    async deleteCustomPersona(slug) {
        return new Promise((resolve, reject) => {
            this.db.run('DELETE FROM custom_personas WHERE slug = ?', [slug], function onDelete(err) {
                if (err) return reject(err);
                resolve(this.changes || 0);
            });
        });
    }

    async getCallTemplates() {
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT id, name, description, prompt, first_message, version, business_id, voice_model,
                       speko_agent_id, speko_agent_version,
                       objective_tags, supports_payment, supports_digit_capture,
                       requires_otp, default_profile, expected_length, allow_terminator, terminator_char,
                       payment_enabled, payment_connector, payment_amount, payment_currency, payment_description,
                       payment_policy,
                       payment_start_message, payment_success_message, payment_failure_message, payment_retry_message,
                       lifecycle_state, submitted_for_review_at, reviewed_at, reviewed_by, review_note, live_at, live_by,
                       created_at, updated_at
                FROM call_templates
                ORDER BY id DESC
            `;
            this.db.all(sql, [], (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
    }

    async getCallTemplatesForSpekoAgent(agentId) {
        const normalizedAgentId = String(agentId || '').trim();
        if (!normalizedAgentId) return [];
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT id, name, version, speko_agent_id, speko_agent_version, lifecycle_state
                FROM call_templates
                WHERE TRIM(COALESCE(speko_agent_id, '')) = ?
                ORDER BY id ASC
            `;
            this.db.all(sql, [normalizedAgentId], (err, rows) => {
                if (err) reject(err);
                else resolve(rows || []);
            });
        });
    }

    async getCallTemplateById(id) {
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT id, name, description, prompt, first_message, version, business_id, voice_model,
                       speko_agent_id, speko_agent_version,
                       objective_tags, supports_payment, supports_digit_capture,
                       requires_otp, default_profile, expected_length, allow_terminator, terminator_char,
                       payment_enabled, payment_connector, payment_amount, payment_currency, payment_description,
                       payment_policy,
                       payment_start_message, payment_success_message, payment_failure_message, payment_retry_message,
                       lifecycle_state, submitted_for_review_at, reviewed_at, reviewed_by, review_note, live_at, live_by,
                       created_at, updated_at
                FROM call_templates
                WHERE id = ?
            `;
            this.db.get(sql, [id], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row || null);
                }
            });
        });
    }

    async createCallTemplate(payload) {
        const {
            name,
            description = null,
            prompt = null,
            first_message,
            version = 1,
            business_id = null,
            voice_model = null,
            speko_agent_id = null,
            speko_agent_version = null,
            objective_tags = null,
            supports_payment = null,
            supports_digit_capture = null,
            requires_otp = 0,
            default_profile = null,
            expected_length = null,
            allow_terminator = 0,
            terminator_char = null,
            payment_enabled = 0,
            payment_connector = null,
            payment_amount = null,
            payment_currency = null,
            payment_description = null,
            payment_policy = null,
            payment_start_message = null,
            payment_success_message = null,
            payment_failure_message = null,
            payment_retry_message = null,
            lifecycle_state = 'draft',
            submitted_for_review_at = null,
            reviewed_at = null,
            reviewed_by = null,
            review_note = null,
            live_at = null,
            live_by = null
        } = payload || {};
        const normalizedVersionParsed = Number(version);
        const normalizedVersion = Number.isFinite(normalizedVersionParsed) && normalizedVersionParsed > 0
            ? Math.max(1, Math.floor(normalizedVersionParsed))
            : 1;
        let normalizedObjectiveTags = null;
        if (objective_tags !== null && objective_tags !== undefined && objective_tags !== '') {
            if (Array.isArray(objective_tags)) {
                const cleaned = objective_tags
                    .map((entry) => String(entry || '').trim())
                    .filter(Boolean);
                normalizedObjectiveTags = cleaned.length ? JSON.stringify(Array.from(new Set(cleaned)).slice(0, 12)) : null;
            } else if (typeof objective_tags === 'string') {
                const trimmed = String(objective_tags).trim();
                if (trimmed.startsWith('[')) {
                    try {
                        const parsed = JSON.parse(trimmed);
                        if (Array.isArray(parsed)) {
                            const cleaned = parsed
                                .map((entry) => String(entry || '').trim())
                                .filter(Boolean);
                            normalizedObjectiveTags = cleaned.length ? JSON.stringify(Array.from(new Set(cleaned)).slice(0, 12)) : null;
                        }
                    } catch (_) {
                        normalizedObjectiveTags = null;
                    }
                } else {
                    const cleaned = trimmed
                        .split(',')
                        .map((entry) => String(entry || '').trim())
                        .filter(Boolean);
                    normalizedObjectiveTags = cleaned.length ? JSON.stringify(Array.from(new Set(cleaned)).slice(0, 12)) : null;
                }
            }
        }
        const normalizedSupportsPayment = supports_payment === null || supports_payment === undefined || supports_payment === ''
            ? null
            : (supports_payment ? 1 : 0);
        const normalizedSupportsDigitCapture = supports_digit_capture === null || supports_digit_capture === undefined || supports_digit_capture === ''
            ? null
            : (supports_digit_capture ? 1 : 0);
        const normalizedRequiresOtp = requires_otp ? 1 : 0;
        const normalizedAllowTerminator = allow_terminator ? 1 : 0;
        const normalizedExpectedLength =
            expected_length === null || expected_length === undefined || expected_length === ''
                ? null
                : Number(expected_length);
        const normalizedPaymentEnabled = payment_enabled ? 1 : 0;
        const paymentAmountParsed = Number(payment_amount);
        const normalizedPaymentAmount =
            Number.isFinite(paymentAmountParsed) && paymentAmountParsed > 0
                ? paymentAmountParsed.toFixed(2)
                : null;
        const normalizedPaymentCurrency = payment_currency
            ? String(payment_currency).trim().toUpperCase().slice(0, 3)
            : null;
        const normalizedPaymentConnector = payment_connector
            ? String(payment_connector).trim().slice(0, 120)
            : null;
        const normalizedPaymentDescription = payment_description
            ? String(payment_description).trim().slice(0, 240)
            : null;
        let normalizedPaymentPolicy = null;
        if (payment_policy !== null && payment_policy !== undefined && payment_policy !== '') {
            if (typeof payment_policy === 'string') {
                const trimmed = String(payment_policy).trim();
                normalizedPaymentPolicy = trimmed || null;
            } else {
                try {
                    normalizedPaymentPolicy = JSON.stringify(payment_policy);
                } catch (_) {
                    normalizedPaymentPolicy = null;
                }
            }
        }
        const normalizedPaymentStartMessage = payment_start_message
            ? String(payment_start_message).trim().slice(0, 240)
            : null;
        const normalizedPaymentSuccessMessage = payment_success_message
            ? String(payment_success_message).trim().slice(0, 240)
            : null;
        const normalizedPaymentFailureMessage = payment_failure_message
            ? String(payment_failure_message).trim().slice(0, 240)
            : null;
        const normalizedPaymentRetryMessage = payment_retry_message
            ? String(payment_retry_message).trim().slice(0, 240)
            : null;
        const normalizedSpekoAgentId = speko_agent_id
            ? String(speko_agent_id).trim().slice(0, 128)
            : null;
        const parsedSpekoAgentVersion = Number(speko_agent_version);
        const normalizedSpekoAgentVersion =
            Number.isInteger(parsedSpekoAgentVersion) && parsedSpekoAgentVersion >= 1
                ? parsedSpekoAgentVersion
                : null;
        const normalizedLifecycleState = String(lifecycle_state || 'draft')
            .trim()
            .toLowerCase();
        const safeLifecycleState = ['draft', 'review', 'approved', 'live'].includes(normalizedLifecycleState)
            ? normalizedLifecycleState
            : 'draft';
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO call_templates (
                    name, description, prompt, first_message, version, business_id, voice_model,
                    speko_agent_id, speko_agent_version,
                    objective_tags, supports_payment, supports_digit_capture,
                    requires_otp, default_profile, expected_length, allow_terminator, terminator_char,
                    payment_enabled, payment_connector, payment_amount, payment_currency, payment_description,
                    payment_policy,
                    payment_start_message, payment_success_message, payment_failure_message, payment_retry_message,
                    lifecycle_state, submitted_for_review_at, reviewed_at, reviewed_by, review_note, live_at, live_by,
                    created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `;
            this.db.run(
                sql,
                [
                    name,
                    description,
                    prompt,
                    first_message,
                    normalizedVersion,
                    business_id,
                    voice_model,
                    normalizedSpekoAgentId,
                    normalizedSpekoAgentVersion,
                    normalizedObjectiveTags,
                    normalizedSupportsPayment,
                    normalizedSupportsDigitCapture,
                    normalizedRequiresOtp,
                    default_profile,
                    Number.isFinite(normalizedExpectedLength) ? normalizedExpectedLength : null,
                    normalizedAllowTerminator,
                    terminator_char,
                    normalizedPaymentEnabled,
                    normalizedPaymentConnector,
                    normalizedPaymentAmount,
                    normalizedPaymentCurrency,
                    normalizedPaymentDescription,
                    normalizedPaymentPolicy,
                    normalizedPaymentStartMessage,
                    normalizedPaymentSuccessMessage,
                    normalizedPaymentFailureMessage,
                    normalizedPaymentRetryMessage,
                    safeLifecycleState,
                    submitted_for_review_at,
                    reviewed_at,
                    reviewed_by,
                    review_note,
                    live_at,
                    live_by
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.lastID);
                    }
                }
            );
        });
    }

    async updateCallTemplate(id, payload, expectedVersion = null, expectedLifecycleState = null, auditEvent = null) {
        const fields = [];
        const values = [];
        const mapping = {
            name: 'name',
            description: 'description',
            prompt: 'prompt',
            first_message: 'first_message',
            business_id: 'business_id',
            voice_model: 'voice_model',
            speko_agent_id: 'speko_agent_id',
            speko_agent_version: 'speko_agent_version',
            objective_tags: 'objective_tags',
            supports_payment: 'supports_payment',
            supports_digit_capture: 'supports_digit_capture',
            requires_otp: 'requires_otp',
            default_profile: 'default_profile',
            expected_length: 'expected_length',
            allow_terminator: 'allow_terminator',
            terminator_char: 'terminator_char',
            payment_enabled: 'payment_enabled',
            payment_connector: 'payment_connector',
            payment_amount: 'payment_amount',
            payment_currency: 'payment_currency',
            payment_description: 'payment_description',
            payment_policy: 'payment_policy',
            payment_start_message: 'payment_start_message',
            payment_success_message: 'payment_success_message',
            payment_failure_message: 'payment_failure_message',
            payment_retry_message: 'payment_retry_message'
        };
        Object.entries(mapping).forEach(([key, column]) => {
            if (payload[key] !== undefined) {
                let value = payload[key];
                if (key === 'payment_enabled') {
                    value = value ? 1 : 0;
                } else if (key === 'speko_agent_id') {
                    value = value === null || value === undefined || value === ''
                        ? null
                        : String(value).trim().slice(0, 128);
                } else if (key === 'speko_agent_version') {
                    const version = Number(value);
                    value = value === null || value === undefined || value === ''
                        ? null
                        : (Number.isInteger(version) && version >= 1 ? version : null);
                } else if (key === 'supports_payment' || key === 'supports_digit_capture') {
                    value = value === null || value === undefined || value === '' ? null : (value ? 1 : 0);
                } else if (key === 'objective_tags') {
                    if (value === null || value === undefined || value === '') {
                        value = null;
                    } else if (Array.isArray(value)) {
                        const cleaned = value
                            .map((entry) => String(entry || '').trim())
                            .filter(Boolean);
                        value = cleaned.length ? JSON.stringify(Array.from(new Set(cleaned)).slice(0, 12)) : null;
                    } else if (typeof value === 'string') {
                        const trimmed = String(value).trim();
                        if (!trimmed) {
                            value = null;
                        } else if (trimmed.startsWith('[')) {
                            try {
                                const parsed = JSON.parse(trimmed);
                                if (Array.isArray(parsed)) {
                                    const cleaned = parsed
                                        .map((entry) => String(entry || '').trim())
                                        .filter(Boolean);
                                    value = cleaned.length ? JSON.stringify(Array.from(new Set(cleaned)).slice(0, 12)) : null;
                                } else {
                                    value = null;
                                }
                            } catch (_) {
                                value = null;
                            }
                        } else {
                            const cleaned = trimmed
                                .split(',')
                                .map((entry) => String(entry || '').trim())
                                .filter(Boolean);
                            value = cleaned.length ? JSON.stringify(Array.from(new Set(cleaned)).slice(0, 12)) : null;
                        }
                    } else {
                        value = null;
                    }
                } else if (key === 'payment_connector') {
                    value = value ? String(value).trim().slice(0, 120) : null;
                } else if (key === 'payment_amount') {
                    const parsed = Number(value);
                    value = Number.isFinite(parsed) && parsed > 0 ? parsed.toFixed(2) : null;
                } else if (key === 'payment_currency') {
                    const normalized = String(value || '').trim().toUpperCase();
                    value = normalized ? normalized.slice(0, 3) : null;
                } else if (key === 'payment_description') {
                    value = value ? String(value).trim().slice(0, 240) : null;
                } else if (key === 'payment_policy') {
                    if (value === null || value === undefined || value === '') {
                        value = null;
                    } else if (typeof value === 'string') {
                        value = String(value).trim() || null;
                    } else {
                        try {
                            value = JSON.stringify(value);
                        } catch (_) {
                            value = null;
                        }
                    }
                } else if (
                    key === 'payment_start_message'
                    || key === 'payment_success_message'
                    || key === 'payment_failure_message'
                    || key === 'payment_retry_message'
                ) {
                    value = value ? String(value).trim().slice(0, 240) : null;
                }
                fields.push(`${column} = ?`);
                values.push(value);
            }
        });
        if (!fields.length) {
            return 0;
        }
        const lifecycleStateGuard = ['draft', 'review', 'approved', 'live']
            .includes(String(expectedLifecycleState || '').toLowerCase())
            ? String(expectedLifecycleState).toLowerCase()
            : null;
        const lifecycleReset = ['review', 'approved', 'live'].includes(lifecycleStateGuard);
        if (lifecycleReset) {
            fields.push(
                "lifecycle_state = 'draft'",
                'submitted_for_review_at = NULL',
                'reviewed_at = NULL',
                'reviewed_by = NULL',
                'review_note = NULL',
                'live_at = NULL',
                'live_by = NULL',
            );
        }
        fields.push('version = COALESCE(version, 1) + 1');
        fields.push('updated_at = CURRENT_TIMESTAMP');
        values.push(id);
        const versionGuard = Number.isSafeInteger(Number(expectedVersion)) && Number(expectedVersion) > 0;
        if (versionGuard) values.push(Number(expectedVersion));
        if (lifecycleStateGuard) values.push(lifecycleStateGuard);
        if (auditEvent && !versionGuard) {
            throw new Error('Audited call-template updates require expectedVersion.');
        }
        return new Promise((resolve, reject) => {
            const sql = `UPDATE call_templates SET ${fields.join(', ')} WHERE id = ?${versionGuard ? ' AND COALESCE(version, 1) = ?' : ''}${lifecycleStateGuard ? " AND COALESCE(lifecycle_state, 'draft') = ?" : ''}`;
            if (!versionGuard) {
                this.db.run(sql, values, function(err) {
                    if (err) reject(err);
                    else resolve(this.changes);
                });
                return;
            }
            const connection = this.db;
            connection.serialize(() => {
                connection.run('BEGIN IMMEDIATE', (beginError) => {
                    if (beginError) return reject(beginError);
                    connection.run(sql, values, function(updateError) {
                        if (updateError) {
                            connection.run('ROLLBACK');
                            return reject(updateError);
                        }
                        if (this.changes === 0) {
                            connection.run('ROLLBACK');
                            return resolve(0);
                        }
                        const shouldRecordEvent = Boolean(auditEvent) || lifecycleReset;
                        if (!shouldRecordEvent) {
                            connection.run('COMMIT', (commitError) => {
                                if (commitError) {
                                    connection.run('ROLLBACK');
                                    reject(commitError);
                                } else {
                                    resolve(1);
                                }
                            });
                            return;
                        }
                        const event = auditEvent || {
                            type: 'reset_to_draft_by_edit',
                            details: { previous_state: lifecycleStateGuard },
                        };
                        connection.run(
                            `INSERT INTO call_template_governance_events
                                (template_id, template_version, event_type, actor_id, actor_source, details)
                             VALUES (?, ?, ?, ?, ?, ?)`,
                            [
                                id,
                                Number(expectedVersion) + 1,
                                String(event.type || 'script_updated').slice(0, 64),
                                event.actor_id == null ? null : String(event.actor_id).slice(0, 128),
                                event.actor_source ? String(event.actor_source).slice(0, 40) : null,
                                JSON.stringify(event.details || {}),
                            ],
                            (eventError) => {
                                if (eventError) {
                                    connection.run('ROLLBACK');
                                    return reject(eventError);
                                }
                                connection.run('COMMIT', (commitError) => {
                                    if (commitError) {
                                        connection.run('ROLLBACK');
                                        reject(commitError);
                                    } else {
                                        resolve(1);
                                    }
                                });
                            },
                        );
                    });
                });
            });
        });
    }

    async deleteCallTemplate(id) {
        return new Promise((resolve, reject) => {
            this.db.run('DELETE FROM call_templates WHERE id = ?', [id], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes);
                }
            });
        });
    }

    async getCallTemplateReleaseEvidence(templateId, version) {
        return new Promise((resolve, reject) => {
            this.db.get(
                `SELECT template_id, template_version, evidence, actor_id, actor_source, updated_at
                 FROM call_template_release_evidence
                 WHERE template_id = ? AND template_version = ?
                 LIMIT 1`,
                [templateId, version],
                (err, row) => err ? reject(err) : resolve(row || null),
            );
        });
    }

    async saveCallTemplateReleaseEvidence(templateId, version, evidence, actor = {}) {
        const serializedEvidence = JSON.stringify(evidence || {});
        const actorId = actor.actor_id ? String(actor.actor_id).slice(0, 128) : null;
        const actorSource = actor.actor_source ? String(actor.actor_source).slice(0, 40) : null;
        return new Promise((resolve, reject) => {
            const connection = this.db;
            connection.serialize(() => {
                connection.run('BEGIN IMMEDIATE', (beginError) => {
                    if (beginError) return reject(beginError);
                    connection.get(
                        `SELECT version, lifecycle_state FROM call_templates WHERE id = ?`,
                        [templateId],
                        (selectError, script) => {
                            if (selectError) {
                                connection.run('ROLLBACK');
                                return reject(selectError);
                            }
                            if (
                                !script
                                || Number(script.version) !== Number(version)
                                || String(script.lifecycle_state || 'draft') !== 'draft'
                            ) {
                                connection.run('ROLLBACK');
                                const error = new Error('Call script changed before release evidence was saved.');
                                error.code = 'call_script_release_evidence_conflict';
                                error.status = 409;
                                return reject(error);
                            }
                            connection.run(
                                `INSERT INTO call_template_release_evidence (
                                    template_id, template_version, evidence, actor_id, actor_source, updated_at
                                 ) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                                 ON CONFLICT(template_id, template_version) DO UPDATE SET
                                    evidence = excluded.evidence,
                                    actor_id = excluded.actor_id,
                                    actor_source = excluded.actor_source,
                                    updated_at = CURRENT_TIMESTAMP`,
                                [templateId, version, serializedEvidence, actorId, actorSource],
                                (saveError) => {
                                    if (saveError) {
                                        connection.run('ROLLBACK');
                                        return reject(saveError);
                                    }
                                    connection.run(
                                        `INSERT INTO call_template_governance_events
                                            (template_id, template_version, event_type, actor_id, actor_source, details)
                                         VALUES (?, ?, 'release_evidence_saved', ?, ?, ?)`,
                                        [
                                            templateId,
                                            version,
                                            actorId,
                                            actorSource,
                                            JSON.stringify({
                                                evidence_snapshot: evidence || {},
                                            }),
                                        ],
                                        (eventError) => {
                                            if (eventError) {
                                                connection.run('ROLLBACK');
                                                return reject(eventError);
                                            }
                                            connection.run('COMMIT', (commitError) => {
                                                if (commitError) {
                                                    connection.run('ROLLBACK');
                                                    reject(commitError);
                                                } else {
                                                    resolve();
                                                }
                                            });
                                        },
                                    );
                                },
                            );
                        },
                    );
                });
            });
        });
    }

    async createCallTemplateTestRun(run = {}) {
        const values = [
            String(run.run_id || '').slice(0, 80),
            Number(run.template_id),
            Number(run.template_version),
            run.speko_agent_id ? String(run.speko_agent_id).slice(0, 128) : null,
            Number.isSafeInteger(Number(run.speko_agent_version))
                ? Number(run.speko_agent_version)
                : null,
            String(run.validation_type || 'template_render').slice(0, 40),
            run.status === 'passed' ? 'passed' : 'failed',
            Math.max(0, Number(run.required_variable_count) || 0),
            Math.max(0, Number(run.missing_variable_count) || 0),
        ];
        return new Promise((resolve, reject) => {
            this.db.run(
                `INSERT INTO call_template_test_runs (
                    run_id, template_id, template_version, speko_agent_id, speko_agent_version,
                    validation_type, status, required_variable_count, missing_variable_count
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                values,
                (err) => err ? reject(err) : resolve(run.run_id),
            );
        });
    }

    async getCallTemplateTestRun(runId) {
        return new Promise((resolve, reject) => {
            this.db.get(
                `SELECT run_id, template_id, template_version, speko_agent_id, speko_agent_version,
                        validation_type, status, required_variable_count, missing_variable_count, created_at
                 FROM call_template_test_runs
                 WHERE run_id = ?
                 LIMIT 1`,
                [String(runId || '').slice(0, 80)],
                (err, row) => err ? reject(err) : resolve(row || null),
            );
        });
    }

    async listCallTemplateTestRuns(templateId, version, limit = 20) {
        const safeLimit = Number.isSafeInteger(Number(limit))
            ? Math.max(1, Math.min(50, Number(limit)))
            : 20;
        return new Promise((resolve, reject) => {
            this.db.all(
                `SELECT run_id, template_id, template_version, speko_agent_id, speko_agent_version,
                        validation_type, status, required_variable_count, missing_variable_count, created_at
                 FROM call_template_test_runs
                 WHERE template_id = ? AND template_version = ?
                 ORDER BY created_at DESC, run_id DESC
                 LIMIT ?`,
                [templateId, version, safeLimit],
                (err, rows) => err ? reject(err) : resolve(rows || []),
            );
        });
    }

    async listCallTemplateGovernanceEvents(templateId, limit = 50) {
        const safeLimit = Number.isSafeInteger(Number(limit))
            ? Math.max(1, Math.min(100, Number(limit)))
            : 50;
        return new Promise((resolve, reject) => {
            this.db.all(
                `SELECT id, template_id, template_version, event_type, actor_id, actor_source, details, created_at
                 FROM call_template_governance_events
                 WHERE template_id = ?
                 ORDER BY id DESC
                 LIMIT ?`,
                [templateId, safeLimit],
                (err, rows) => err ? reject(err) : resolve(rows || []),
            );
        });
    }

    async transitionCallTemplateLifecycle(templateId, options = {}) {
        const { expectedVersion, expectedState, updates = {}, event = {} } = options;
        const mapping = {
            lifecycle_state: 'lifecycle_state',
            submitted_for_review_at: 'submitted_for_review_at',
            reviewed_at: 'reviewed_at',
            reviewed_by: 'reviewed_by',
            review_note: 'review_note',
            live_at: 'live_at',
            live_by: 'live_by',
        };
        const assignments = [];
        const values = [];
        for (const [key, column] of Object.entries(mapping)) {
            if (!Object.prototype.hasOwnProperty.call(updates, key)) continue;
            assignments.push(`${column} = ?`);
            values.push(key === 'review_note' && updates[key] != null
                ? String(updates[key]).slice(0, 500)
                : updates[key] == null ? null : String(updates[key]));
        }
        if (!assignments.length) return 0;
        assignments.push('updated_at = CURRENT_TIMESTAMP');

        return new Promise((resolve, reject) => {
            const connection = this.db;
            connection.serialize(() => {
                connection.run('BEGIN IMMEDIATE', (beginError) => {
                    if (beginError) return reject(beginError);
                    connection.run(
                        `UPDATE call_templates
                         SET ${assignments.join(', ')}
                         WHERE id = ? AND COALESCE(version, 1) = ?
                           AND COALESCE(lifecycle_state, 'draft') = ?`,
                        [...values, templateId, expectedVersion, expectedState],
                        function(updateError) {
                            if (updateError) {
                                connection.run('ROLLBACK');
                                return reject(updateError);
                            }
                            if (this.changes === 0) {
                                connection.run('ROLLBACK');
                                return resolve(0);
                            }
                            const nextState = updates.lifecycle_state || expectedState;
                            const eventDetails = JSON.stringify(event.details || {});
                            connection.run(
                                `INSERT INTO call_template_governance_events
                                    (template_id, template_version, event_type, actor_id, actor_source, details)
                                 VALUES (?, ?, ?, ?, ?, ?)`,
                                [
                                    templateId,
                                    expectedVersion,
                                    String(event.type || `lifecycle_${nextState}`).slice(0, 64),
                                    event.actor_id ? String(event.actor_id).slice(0, 128) : null,
                                    event.actor_source ? String(event.actor_source).slice(0, 40) : null,
                                    eventDetails,
                                ],
                                (eventError) => {
                                    if (eventError) {
                                        connection.run('ROLLBACK');
                                        return reject(eventError);
                                    }
                                    connection.run('COMMIT', (commitError) => {
                                        if (commitError) {
                                            connection.run('ROLLBACK');
                                            reject(commitError);
                                        } else {
                                            resolve(1);
                                        }
                                    });
                                },
                            );
                        },
                    );
                });
            });
        });
    }

    async promoteCallTemplateLiveIfVersion(templateId, actor = {}, expectedVersion) {
        return new Promise((resolve, reject) => {
            const connection = this.db;
            connection.serialize(() => {
                connection.run('BEGIN IMMEDIATE', (beginError) => {
                    if (beginError) return reject(beginError);
                    connection.run(
                        `UPDATE call_templates
                         SET lifecycle_state = 'live',
                             live_at = CURRENT_TIMESTAMP,
                             live_by = ?,
                             updated_at = CURRENT_TIMESTAMP
                         WHERE id = ? AND COALESCE(version, 1) = ?
                           AND COALESCE(lifecycle_state, 'draft') = 'approved'`,
                        [
                            actor.actor_id == null ? null : String(actor.actor_id).slice(0, 128),
                            templateId,
                            expectedVersion,
                        ],
                        function(promoteError) {
                            if (promoteError) {
                                connection.run('ROLLBACK');
                                return reject(promoteError);
                            }
                            if (this.changes === 0) {
                                connection.run('ROLLBACK');
                                return resolve(0);
                            }
                            connection.run(
                                `UPDATE call_templates
                                 SET lifecycle_state = 'approved',
                                     live_at = NULL,
                                     live_by = NULL,
                                     updated_at = CURRENT_TIMESTAMP
                                 WHERE lifecycle_state = 'live' AND id != ?`,
                                [templateId],
                                (demoteError) => {
                                    if (demoteError) {
                                        connection.run('ROLLBACK');
                                        return reject(demoteError);
                                    }
                                    connection.run(
                                        `INSERT INTO call_template_governance_events
                                            (template_id, template_version, event_type, actor_id, actor_source, details)
                                         VALUES (?, ?, 'promoted_live', ?, ?, '{}')`,
                                        [
                                            templateId,
                                            expectedVersion,
                                            actor.actor_id == null ? null : String(actor.actor_id).slice(0, 128),
                                            actor.actor_source ? String(actor.actor_source).slice(0, 40) : null,
                                        ],
                                        (eventError) => {
                                            if (eventError) {
                                                connection.run('ROLLBACK');
                                                return reject(eventError);
                                            }
                                            connection.run('COMMIT', (commitError) => {
                                                if (commitError) {
                                                    connection.run('ROLLBACK');
                                                    reject(commitError);
                                                } else {
                                                    resolve(1);
                                                }
                                            });
                                        },
                                    );
                                },
                            );
                        },
                    );
                });
            });
        });
    }

    async listCallTemplateVersions(templateId, limit = 20) {
        const safeLimit = Number.isFinite(Number(limit))
            ? Math.max(1, Math.min(100, Math.floor(Number(limit))))
            : 20;
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT id, template_id, version, snapshot, reason, created_by, created_at
                FROM call_template_versions
                WHERE template_id = ?
                ORDER BY version DESC
                LIMIT ?
            `;
            this.db.all(sql, [templateId, safeLimit], (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
    }

    async getCallTemplateVersion(templateId, version) {
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT id, template_id, version, snapshot, reason, created_by, created_at
                FROM call_template_versions
                WHERE template_id = ? AND version = ?
                LIMIT 1
            `;
            this.db.get(sql, [templateId, version], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row || null);
                }
            });
        });
    }

    async saveCallTemplateVersion(templateId, version, snapshot, options = {}) {
        const safeVersion = Number.isFinite(Number(version))
            ? Math.max(1, Math.floor(Number(version)))
            : 1;
        const reason = options.reason ? String(options.reason).slice(0, 120) : null;
        const createdBy = options.created_by ? String(options.created_by).slice(0, 120) : null;
        const serializedSnapshot = typeof snapshot === 'string'
            ? snapshot
            : JSON.stringify(snapshot || {});
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO call_template_versions (
                    template_id, version, snapshot, reason, created_by, created_at
                )
                VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(template_id, version) DO UPDATE SET
                    snapshot = excluded.snapshot,
                    reason = excluded.reason,
                    created_by = excluded.created_by,
                    created_at = CURRENT_TIMESTAMP
            `;
            this.db.run(
                sql,
                [templateId, safeVersion, serializedSnapshot, reason, createdBy],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes);
                    }
                },
            );
        });
    }

    async setCallTemplateLifecycle(templateId, updates = {}) {
        const fields = [];
        const values = [];
        const mapping = {
            lifecycle_state: 'lifecycle_state',
            submitted_for_review_at: 'submitted_for_review_at',
            reviewed_at: 'reviewed_at',
            reviewed_by: 'reviewed_by',
            review_note: 'review_note',
            live_at: 'live_at',
            live_by: 'live_by',
        };
        Object.entries(mapping).forEach(([key, column]) => {
            if (!Object.prototype.hasOwnProperty.call(updates, key)) {
                return;
            }
            let value = updates[key];
            if (key === 'lifecycle_state') {
                const normalized = String(value || '').trim().toLowerCase();
                value = ['draft', 'review', 'approved', 'live'].includes(normalized)
                    ? normalized
                    : 'draft';
            } else if (key === 'review_note') {
                value = value === null || value === undefined ? null : String(value).slice(0, 500);
            } else {
                value = value === null || value === undefined ? null : String(value);
            }
            fields.push(`${column} = ?`);
            values.push(value);
        });
        if (!fields.length) {
            return 0;
        }
        fields.push('updated_at = CURRENT_TIMESTAMP');
        values.push(templateId);
        return new Promise((resolve, reject) => {
            const sql = `UPDATE call_templates SET ${fields.join(', ')} WHERE id = ?`;
            this.db.run(sql, values, function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes);
                }
            });
        });
    }

    async promoteCallTemplateLive(templateId, actor = null) {
        const safeActor = actor === null || actor === undefined ? null : String(actor).slice(0, 120);
        return new Promise((resolve, reject) => {
            const dbConn = this.db;
            dbConn.serialize(() => {
                dbConn.run('BEGIN TRANSACTION');
                dbConn.run(
                    `UPDATE call_templates
                     SET lifecycle_state = 'approved',
                         live_at = NULL,
                         live_by = NULL,
                         updated_at = CURRENT_TIMESTAMP
                     WHERE lifecycle_state = 'live' AND id != ?`,
                    [templateId],
                    (demoteErr) => {
                        if (demoteErr) {
                            dbConn.run('ROLLBACK');
                            reject(demoteErr);
                            return;
                        }
                        dbConn.run(
                            `UPDATE call_templates
                             SET lifecycle_state = 'live',
                                 live_at = CURRENT_TIMESTAMP,
                                 live_by = ?,
                                 updated_at = CURRENT_TIMESTAMP
                             WHERE id = ?`,
                            [safeActor, templateId],
                            function(promoteErr) {
                                if (promoteErr) {
                                    dbConn.run('ROLLBACK');
                                    reject(promoteErr);
                                    return;
                                }
                                if (this.changes === 0) {
                                    dbConn.run('ROLLBACK');
                                    resolve(0);
                                    return;
                                }
                                const promotedChanges = this.changes;
                                dbConn.run('COMMIT', (commitErr) => {
                                    if (commitErr) {
                                        dbConn.run('ROLLBACK');
                                        reject(commitErr);
                                    } else {
                                        resolve(promotedChanges);
                                    }
                                });
                            },
                        );
                    },
                );
            });
        });
    }

    // Enhanced transcript with personality tracking (supports both table names)
    async addTranscript(transcriptData) {
        const { 
            call_sid, 
            speaker, 
            message, 
            interaction_count,
            personality_used = null,
            adaptation_data = null,
            confidence_score = null
        } = transcriptData;
        
        return new Promise((resolve, reject) => {
            // Insert into both tables for backward compatibility
            const insertIntoTable = (tableName) => {
                return new Promise((resolve, reject) => {
                    const stmt = this.db.prepare(`
                        INSERT INTO ${tableName} (
                            call_sid, speaker, message, interaction_count, 
                            personality_used, adaptation_data, confidence_score
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                    `);
                    
                    stmt.run([
                        call_sid, 
                        speaker, 
                        message, 
                        interaction_count,
                        personality_used,
                        adaptation_data,
                        confidence_score
                    ], function(err) {
                        if (err) {
                            reject(err);
                        } else {
                            resolve(this.lastID);
                        }
                    });
                    stmt.finalize();
                });
            };

            // Insert into both tables
            Promise.all([
                insertIntoTable('call_transcripts'),
                insertIntoTable('transcripts')
            ]).then((results) => {
                resolve(results[0]); // Return the first table's lastID
            }).catch((error) => {
                void recordTranscriptPersistenceFailure(this, {
                    callSid: call_sid,
                    speaker,
                });
                reject(error);
            });
        });
    }

    async addCallDigitEvent(payload = {}) {
        const {
            call_sid,
            source = 'unknown',
            profile = 'generic',
            digits = null,
            len = digits ? String(digits).length : null,
            accepted = false,
            reason = null,
            metadata = null
        } = payload;

        return new Promise((resolve, reject) => {
            const stmt = this.db.prepare(`
                INSERT INTO call_digits (
                    call_sid, source, profile, digits, len, accepted, reason, metadata
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `);

            stmt.run([
                call_sid,
                source,
                profile,
                digits,
                len,
                accepted ? 1 : 0,
                reason,
                metadata ? JSON.stringify(metadata) : null
            ], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.lastID);
                }
            });
            stmt.finalize();
        });
    }

    async getCallDigits(call_sid) {
        return new Promise((resolve, reject) => {
            this.db.all(
                `SELECT * FROM call_digits WHERE call_sid = ? ORDER BY created_at ASC, id ASC`,
                [call_sid],
                (err, rows) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(rows || []);
                    }
                }
            );
        });
    }

    async getCallMemory(call_sid) {
        return new Promise((resolve, reject) => {
            this.db.get(
                `SELECT * FROM gpt_call_memory WHERE call_sid = ?`,
                [call_sid],
                (err, row) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(row || null);
                    }
                }
            );
        });
    }

    async upsertCallMemory(call_sid, payload = {}) {
        const summary = typeof payload.summary === 'string' ? payload.summary : '';
        const summaryTurns = Number.isFinite(Number(payload.summary_turns))
            ? Number(payload.summary_turns)
            : 0;
        const metadata = payload.metadata && typeof payload.metadata === 'object'
            ? JSON.stringify(payload.metadata)
            : null;

        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO gpt_call_memory (call_sid, summary, summary_turns, metadata, summary_updated_at)
                VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(call_sid) DO UPDATE SET
                    summary = excluded.summary,
                    summary_turns = excluded.summary_turns,
                    metadata = excluded.metadata,
                    summary_updated_at = CURRENT_TIMESTAMP
            `;
            this.db.run(sql, [call_sid, summary, summaryTurns, metadata], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes || 0);
                }
            });
        });
    }

    async listCallMemoryFacts(call_sid, limit = 20, maxAgeDays = 14) {
        const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
        const safeMaxAgeDays = Math.min(Math.max(Number(maxAgeDays) || 14, 1), 90);
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT id, call_sid, fact_key, fact_text, confidence, source, last_seen_at, created_at
                FROM gpt_memory_facts
                WHERE call_sid = ?
                  AND last_seen_at >= datetime('now', ?)
                ORDER BY confidence DESC, last_seen_at DESC, id DESC
                LIMIT ?
            `;
            this.db.all(sql, [call_sid, `-${safeMaxAgeDays} days`, safeLimit], (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
    }

    async upsertCallMemoryFact(payload = {}) {
        const {
            call_sid,
            fact_key,
            fact_text,
            confidence = 0.5,
            source = 'derived'
        } = payload;
        if (!call_sid || !fact_key || !fact_text) {
            return 0;
        }
        const safeConfidence = Math.max(0, Math.min(1, Number(confidence) || 0.5));

        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO gpt_memory_facts (
                    call_sid, fact_key, fact_text, confidence, source, last_seen_at
                )
                VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(call_sid, fact_key) DO UPDATE SET
                    fact_text = excluded.fact_text,
                    confidence = excluded.confidence,
                    source = excluded.source,
                    last_seen_at = CURRENT_TIMESTAMP
            `;
            this.db.run(
                sql,
                [call_sid, fact_key, fact_text, safeConfidence, String(source || 'derived')],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes || 0);
                    }
                }
            );
        });
    }

    async addGptToolAudit(payload = {}) {
        const {
            call_sid = null,
            trace_id = null,
            tool_name = null,
            idempotency_key = null,
            input_hash = null,
            request_payload = null,
            response_payload = null,
            status = 'unknown',
            error_message = null,
            duration_ms = null,
            metadata = null
        } = payload;
        if (!tool_name) {
            return 0;
        }

        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO gpt_tool_audit (
                    call_sid, trace_id, tool_name, idempotency_key, input_hash,
                    request_payload, response_payload, status, error_message, duration_ms, metadata
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `;
            this.db.run(
                sql,
                [
                    call_sid,
                    trace_id,
                    tool_name,
                    idempotency_key,
                    input_hash,
                    request_payload ? JSON.stringify(request_payload) : null,
                    response_payload ? JSON.stringify(response_payload) : null,
                    String(status || 'unknown'),
                    error_message,
                    Number.isFinite(Number(duration_ms)) ? Number(duration_ms) : null,
                    metadata ? JSON.stringify(metadata) : null
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.lastID || 0);
                    }
                }
            );
        });
    }

    async getGptToolAuditByIdempotency(idempotency_key) {
        if (!idempotency_key) return null;
        return new Promise((resolve, reject) => {
            this.db.get(
                `SELECT * FROM gpt_tool_audit
                 WHERE idempotency_key = ? AND status IN ('ok', 'cached')
                 ORDER BY id DESC LIMIT 1`,
                [idempotency_key],
                (err, row) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(row || null);
                    }
                }
            );
        });
    }

    async reserveGptToolIdempotency(payload = {}) {
        const {
            idempotency_key,
            call_sid = null,
            trace_id = null,
            tool_name = null,
            input_hash = null,
        } = payload;
        if (!idempotency_key || !tool_name) {
            return { reserved: false };
        }
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO gpt_tool_idempotency (
                    idempotency_key, call_sid, trace_id, tool_name, input_hash, status, updated_at
                )
                VALUES (?, ?, ?, ?, ?, 'pending', CURRENT_TIMESTAMP)
                ON CONFLICT(idempotency_key) DO NOTHING
            `;
            this.db.run(
                sql,
                [idempotency_key, call_sid, trace_id, tool_name, input_hash],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve({ reserved: (this.changes || 0) > 0 });
                    }
                }
            );
        });
    }

    async getGptToolIdempotency(idempotency_key) {
        if (!idempotency_key) return null;
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT *
                FROM gpt_tool_idempotency
                WHERE idempotency_key = ?
                LIMIT 1
            `;
            this.db.get(sql, [idempotency_key], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row || null);
                }
            });
        });
    }

    async completeGptToolIdempotency(payload = {}) {
        const {
            idempotency_key,
            call_sid = null,
            trace_id = null,
            tool_name = null,
            input_hash = null,
            status = 'failed',
            response_payload = null,
            error_message = null,
        } = payload;
        if (!idempotency_key || !tool_name) return 0;
        const safeStatus = ['pending', 'ok', 'failed'].includes(String(status))
            ? String(status)
            : 'failed';
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO gpt_tool_idempotency (
                    idempotency_key, call_sid, trace_id, tool_name, input_hash,
                    status, response_payload, error_message, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(idempotency_key) DO UPDATE SET
                    call_sid = COALESCE(excluded.call_sid, gpt_tool_idempotency.call_sid),
                    trace_id = COALESCE(excluded.trace_id, gpt_tool_idempotency.trace_id),
                    tool_name = COALESCE(excluded.tool_name, gpt_tool_idempotency.tool_name),
                    input_hash = COALESCE(excluded.input_hash, gpt_tool_idempotency.input_hash),
                    status = excluded.status,
                    response_payload = excluded.response_payload,
                    error_message = excluded.error_message,
                    updated_at = CURRENT_TIMESTAMP
            `;
            this.db.run(
                sql,
                [
                    idempotency_key,
                    call_sid,
                    trace_id,
                    tool_name,
                    input_hash,
                    safeStatus,
                    response_payload != null ? JSON.stringify(response_payload) : null,
                    error_message,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes || 0);
                    }
                }
            );
        });
    }

    async upsertPaypalPaymentSession(payload = {}) {
        const externalId = String(payload.external_id || '').trim();
        const action = String(payload.action || '').trim();
        if (!externalId || !action) return 0;

        const metadata =
            payload.metadata && typeof payload.metadata === 'object'
                ? JSON.stringify(payload.metadata)
                : payload.metadata || null;

        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO paypal_payment_sessions (
                    call_sid, action, external_id, status, amount, currency,
                    approval_url, idempotency_key, metadata, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(external_id) DO UPDATE SET
                    call_sid = COALESCE(excluded.call_sid, paypal_payment_sessions.call_sid),
                    action = excluded.action,
                    status = COALESCE(excluded.status, paypal_payment_sessions.status),
                    amount = COALESCE(excluded.amount, paypal_payment_sessions.amount),
                    currency = COALESCE(excluded.currency, paypal_payment_sessions.currency),
                    approval_url = COALESCE(excluded.approval_url, paypal_payment_sessions.approval_url),
                    idempotency_key = COALESCE(excluded.idempotency_key, paypal_payment_sessions.idempotency_key),
                    metadata = COALESCE(excluded.metadata, paypal_payment_sessions.metadata),
                    updated_at = CURRENT_TIMESTAMP
            `;
            this.db.run(
                sql,
                [
                    payload.call_sid || null,
                    action,
                    externalId,
                    payload.status || null,
                    payload.amount != null ? String(payload.amount) : null,
                    payload.currency || null,
                    payload.approval_url || null,
                    payload.idempotency_key || null,
                    metadata,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes || 0);
                    }
                }
            );
        });
    }

    async getPaypalPaymentSession(external_id) {
        const externalId = String(external_id || '').trim();
        if (!externalId) return null;
        return new Promise((resolve, reject) => {
            this.db.get(
                `SELECT *
                 FROM paypal_payment_sessions
                 WHERE external_id = ?
                 LIMIT 1`,
                [externalId],
                (err, row) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(row || null);
                    }
                }
            );
        });
    }

    async listPaypalPaymentSessions(filters = {}) {
        const externalId = String(filters.external_id || '').trim();
        const callSid = String(filters.call_sid || '').trim();
        const limit = Math.max(1, Math.min(25, Number(filters.limit) || 10));
        if (!externalId && !callSid) return [];

        const where = [];
        const params = [];
        if (externalId) {
            where.push('external_id = ?');
            params.push(externalId);
        }
        if (callSid) {
            where.push('call_sid = ?');
            params.push(callSid);
        }
        params.push(limit);

        return new Promise((resolve, reject) => {
            this.db.all(
                `SELECT *
                 FROM paypal_payment_sessions
                 WHERE ${where.join(' OR ')}
                 ORDER BY updated_at DESC, id DESC
                 LIMIT ?`,
                params,
                (err, rows) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(rows || []);
                    }
                }
            );
        });
    }

    async updatePaypalPaymentSessionStatus(external_id, payload = {}) {
        const externalId = String(external_id || '').trim();
        if (!externalId) return 0;
        const metadata =
            payload.metadata && typeof payload.metadata === 'object'
                ? JSON.stringify(payload.metadata)
                : payload.metadata || null;
        return new Promise((resolve, reject) => {
            this.db.run(
                `UPDATE paypal_payment_sessions
                 SET status = COALESCE(?, status),
                     amount = COALESCE(?, amount),
                     currency = COALESCE(?, currency),
                     metadata = COALESCE(?, metadata),
                     updated_at = CURRENT_TIMESTAMP
                 WHERE external_id = ?`,
                [
                    payload.status || null,
                    payload.amount != null ? String(payload.amount) : null,
                    payload.currency || null,
                    metadata,
                    externalId,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes || 0);
                    }
                }
            );
        });
    }

    async listPaypalPaymentEvents(filters = {}) {
        const externalId = String(filters.external_id || '').trim();
        const callSid = String(filters.call_sid || '').trim();
        const limit = Math.max(1, Math.min(25, Number(filters.limit) || 10));
        if (!externalId && !callSid) return [];

        const eventIds = new Set();
        if (externalId) eventIds.add(externalId);
        if (callSid) {
            const sessions = await this.listPaypalPaymentSessions({
                call_sid: callSid,
                limit,
            });
            sessions.forEach((session) => {
                if (session?.external_id) eventIds.add(session.external_id);
            });
        }
        if (eventIds.size === 0) return [];

        const placeholders = Array.from(eventIds).map(() => '?').join(', ');
        const params = Array.from(eventIds);
        params.push(limit);

        return new Promise((resolve, reject) => {
            this.db.all(
                `SELECT *
                 FROM paypal_payment_events
                 WHERE resource_id IN (${placeholders})
                 ORDER BY created_at DESC, id DESC
                 LIMIT ?`,
                params,
                (err, rows) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(rows || []);
                    }
                }
            );
        });
    }

    async recordPaypalPaymentEvent(payload = {}) {
        const externalEventId = String(payload.external_event_id || '').trim();
        if (!externalEventId) return { inserted: false };
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT OR IGNORE INTO paypal_payment_events (
                    external_event_id, event_type, resource_id, status, payload
                )
                VALUES (?, ?, ?, ?, ?)
            `;
            this.db.run(
                sql,
                [
                    externalEventId,
                    payload.event_type || null,
                    payload.resource_id || null,
                    payload.status || null,
                    payload.payload ? JSON.stringify(payload.payload) : null,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve({ inserted: (this.changes || 0) > 0 });
                    }
                }
            );
        });
    }

    async upsertStripePaymentSession(payload = {}) {
        const externalId = String(payload.external_id || '').trim();
        const action = String(payload.action || '').trim();
        if (!externalId || !action) return 0;

        const metadata =
            payload.metadata && typeof payload.metadata === 'object'
                ? JSON.stringify(payload.metadata)
                : payload.metadata || null;

        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO stripe_payment_sessions (
                    call_sid, action, external_id, status, amount, currency,
                    approval_url, idempotency_key, metadata, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(external_id) DO UPDATE SET
                    call_sid = COALESCE(excluded.call_sid, stripe_payment_sessions.call_sid),
                    action = excluded.action,
                    status = COALESCE(excluded.status, stripe_payment_sessions.status),
                    amount = COALESCE(excluded.amount, stripe_payment_sessions.amount),
                    currency = COALESCE(excluded.currency, stripe_payment_sessions.currency),
                    approval_url = COALESCE(excluded.approval_url, stripe_payment_sessions.approval_url),
                    idempotency_key = COALESCE(excluded.idempotency_key, stripe_payment_sessions.idempotency_key),
                    metadata = COALESCE(excluded.metadata, stripe_payment_sessions.metadata),
                    updated_at = CURRENT_TIMESTAMP
            `;
            this.db.run(
                sql,
                [
                    payload.call_sid || null,
                    action,
                    externalId,
                    payload.status || null,
                    payload.amount != null ? String(payload.amount) : null,
                    payload.currency || null,
                    payload.approval_url || null,
                    payload.idempotency_key || null,
                    metadata,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes || 0);
                    }
                }
            );
        });
    }

    async getStripePaymentSession(external_id) {
        const externalId = String(external_id || '').trim();
        if (!externalId) return null;
        return new Promise((resolve, reject) => {
            this.db.get(
                `SELECT *
                 FROM stripe_payment_sessions
                 WHERE external_id = ?
                 LIMIT 1`,
                [externalId],
                (err, row) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(row || null);
                    }
                }
            );
        });
    }

    async listStripePaymentSessions(filters = {}) {
        const externalId = String(filters.external_id || '').trim();
        const callSid = String(filters.call_sid || '').trim();
        const limit = Math.max(1, Math.min(25, Number(filters.limit) || 10));
        if (!externalId && !callSid) return [];

        const where = [];
        const params = [];
        if (externalId) {
            where.push('external_id = ?');
            params.push(externalId);
        }
        if (callSid) {
            where.push('call_sid = ?');
            params.push(callSid);
        }
        params.push(limit);

        return new Promise((resolve, reject) => {
            this.db.all(
                `SELECT *
                 FROM stripe_payment_sessions
                 WHERE ${where.join(' OR ')}
                 ORDER BY updated_at DESC, id DESC
                 LIMIT ?`,
                params,
                (err, rows) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(rows || []);
                    }
                }
            );
        });
    }

    async updateStripePaymentSessionStatus(external_id, payload = {}) {
        const externalId = String(external_id || '').trim();
        if (!externalId) return 0;
        const metadata =
            payload.metadata && typeof payload.metadata === 'object'
                ? JSON.stringify(payload.metadata)
                : payload.metadata || null;
        return new Promise((resolve, reject) => {
            this.db.run(
                `UPDATE stripe_payment_sessions
                 SET status = COALESCE(?, status),
                     amount = COALESCE(?, amount),
                     currency = COALESCE(?, currency),
                     metadata = COALESCE(?, metadata),
                     updated_at = CURRENT_TIMESTAMP
                 WHERE external_id = ?`,
                [
                    payload.status || null,
                    payload.amount != null ? String(payload.amount) : null,
                    payload.currency || null,
                    metadata,
                    externalId,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes || 0);
                    }
                }
            );
        });
    }

    async listStripePaymentEvents(filters = {}) {
        const externalId = String(filters.external_id || '').trim();
        const callSid = String(filters.call_sid || '').trim();
        const limit = Math.max(1, Math.min(25, Number(filters.limit) || 10));
        if (!externalId && !callSid) return [];

        const eventIds = new Set();
        if (externalId) eventIds.add(externalId);
        if (callSid) {
            const sessions = await this.listStripePaymentSessions({
                call_sid: callSid,
                limit,
            });
            sessions.forEach((session) => {
                if (session?.external_id) eventIds.add(session.external_id);
            });
        }
        if (eventIds.size === 0) return [];

        const placeholders = Array.from(eventIds).map(() => '?').join(', ');
        const params = Array.from(eventIds);
        params.push(limit);

        return new Promise((resolve, reject) => {
            this.db.all(
                `SELECT *
                 FROM stripe_payment_events
                 WHERE resource_id IN (${placeholders})
                 ORDER BY created_at DESC, id DESC
                 LIMIT ?`,
                params,
                (err, rows) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(rows || []);
                    }
                }
            );
        });
    }

    async recordStripePaymentEvent(payload = {}) {
        const externalEventId = String(payload.external_event_id || '').trim();
        if (!externalEventId) return { inserted: false };
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT OR IGNORE INTO stripe_payment_events (
                    external_event_id, event_type, resource_id, status, payload
                )
                VALUES (?, ?, ?, ?, ?)
            `;
            this.db.run(
                sql,
                [
                    externalEventId,
                    payload.event_type || null,
                    payload.resource_id || null,
                    payload.status || null,
                    payload.payload ? JSON.stringify(payload.payload) : null,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve({ inserted: (this.changes || 0) > 0 });
                    }
                }
            );
        });
    }

    async upsertSquarePaymentSession(payload = {}) {
        const externalId = String(payload.external_id || '').trim();
        const action = String(payload.action || '').trim();
        if (!externalId || !action) return 0;

        const metadata =
            payload.metadata && typeof payload.metadata === 'object'
                ? JSON.stringify(payload.metadata)
                : payload.metadata || null;

        const changes = await new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO square_payment_sessions (
                    call_sid, action, external_id, status, amount, currency,
                    approval_url, idempotency_key, metadata, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(external_id) DO UPDATE SET
                    call_sid = COALESCE(excluded.call_sid, square_payment_sessions.call_sid),
                    action = excluded.action,
                    status = COALESCE(excluded.status, square_payment_sessions.status),
                    amount = COALESCE(excluded.amount, square_payment_sessions.amount),
                    currency = COALESCE(excluded.currency, square_payment_sessions.currency),
                    approval_url = COALESCE(excluded.approval_url, square_payment_sessions.approval_url),
                    idempotency_key = COALESCE(excluded.idempotency_key, square_payment_sessions.idempotency_key),
                    metadata = COALESCE(excluded.metadata, square_payment_sessions.metadata),
                    updated_at = CURRENT_TIMESTAMP
            `;
            this.db.run(
                sql,
                [
                    payload.call_sid || null,
                    action,
                    externalId,
                    payload.status || null,
                    payload.amount != null ? String(payload.amount) : null,
                    payload.currency || null,
                    payload.approval_url || null,
                    payload.idempotency_key || null,
                    metadata,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes || 0);
                    }
                }
            );
        });
        const links = collectSquarePaymentSessionLinks(externalId, payload);
        await this.upsertSquarePaymentSessionLinks(externalId, links);
        return changes;
    }

    async upsertSquarePaymentSessionLinks(session_external_id, links = []) {
        const sessionExternalId = String(session_external_id || '').trim();
        if (!sessionExternalId || !Array.isArray(links) || links.length === 0) return 0;
        const normalizedLinks = collectSquarePaymentSessionLinks(sessionExternalId, {
            related_links: links,
        });
        let totalChanges = 0;
        for (const link of normalizedLinks) {
            const changes = await new Promise((resolve, reject) => {
                this.db.run(
                    `INSERT INTO square_payment_session_links (
                        session_external_id, related_type, related_id, updated_at
                     )
                     VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                     ON CONFLICT(related_type, related_id) DO UPDATE SET
                        session_external_id = excluded.session_external_id,
                        updated_at = CURRENT_TIMESTAMP`,
                    [
                        sessionExternalId,
                        link.related_type,
                        link.related_id,
                    ],
                    function(err) {
                        if (err) {
                            reject(err);
                        } else {
                            resolve(this.changes || 0);
                        }
                    }
                );
            });
            totalChanges += changes;
        }
        return totalChanges;
    }

    async getSquarePaymentSession(external_id) {
        const externalId = String(external_id || '').trim();
        if (!externalId) return null;
        return new Promise((resolve, reject) => {
            this.db.get(
                `SELECT *
                 FROM square_payment_sessions
                 WHERE external_id = ?
                 LIMIT 1`,
                [externalId],
                (err, row) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(row || null);
                    }
                }
            );
        });
    }

    async findSquarePaymentSessionByRelatedId(related_id) {
        const relatedId = String(related_id || '').trim();
        if (!relatedId) return null;
        const directSession = await this.getSquarePaymentSession(relatedId);
        if (directSession) return directSession;
        return new Promise((resolve, reject) => {
            this.db.get(
                `SELECT s.*
                 FROM square_payment_session_links l
                 JOIN square_payment_sessions s
                   ON s.external_id = l.session_external_id
                 WHERE l.related_id = ?
                 ORDER BY
                    l.updated_at DESC,
                    s.updated_at DESC,
                    s.id DESC
                 LIMIT 1`,
                [relatedId],
                (err, row) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(row || null);
                    }
                }
            );
        });
    }

    async listSquarePaymentSessions(filters = {}) {
        const externalId = String(filters.external_id || '').trim();
        const callSid = String(filters.call_sid || '').trim();
        const limit = Math.max(1, Math.min(25, Number(filters.limit) || 10));
        if (!externalId && !callSid) return [];

        const where = [];
        const params = [];
        if (externalId) {
            where.push('external_id = ?');
            params.push(externalId);
        }
        if (callSid) {
            where.push('call_sid = ?');
            params.push(callSid);
        }
        params.push(limit);

        return new Promise((resolve, reject) => {
            this.db.all(
                `SELECT *
                 FROM square_payment_sessions
                 WHERE ${where.join(' OR ')}
                 ORDER BY updated_at DESC, id DESC
                 LIMIT ?`,
                params,
                (err, rows) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(rows || []);
                    }
                }
            );
        });
    }

    async updateSquarePaymentSessionStatus(external_id, payload = {}) {
        const externalId = String(external_id || '').trim();
        if (!externalId) return 0;
        const metadata =
            payload.metadata && typeof payload.metadata === 'object'
                ? JSON.stringify(payload.metadata)
                : payload.metadata || null;
        const changes = await new Promise((resolve, reject) => {
            this.db.run(
                `UPDATE square_payment_sessions
                 SET status = COALESCE(?, status),
                     amount = COALESCE(?, amount),
                     currency = COALESCE(?, currency),
                     metadata = COALESCE(?, metadata),
                     updated_at = CURRENT_TIMESTAMP
                 WHERE external_id = ?`,
                [
                    payload.status || null,
                    payload.amount != null ? String(payload.amount) : null,
                    payload.currency || null,
                    metadata,
                    externalId,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes || 0);
                    }
                }
            );
        });
        if (changes > 0) {
            const links = collectSquarePaymentSessionLinks(externalId, payload);
            await this.upsertSquarePaymentSessionLinks(externalId, links);
        }
        return changes;
    }

    async listSquarePaymentEvents(filters = {}) {
        const externalId = String(filters.external_id || '').trim();
        const callSid = String(filters.call_sid || '').trim();
        const limit = Math.max(1, Math.min(25, Number(filters.limit) || 10));
        if (!externalId && !callSid) return [];

        const eventIds = new Set();
        if (externalId) eventIds.add(externalId);
        if (callSid) {
            const sessions = await this.listSquarePaymentSessions({
                call_sid: callSid,
                limit,
            });
            sessions.forEach((session) => {
                if (session?.external_id) eventIds.add(session.external_id);
            });
        }
        if (eventIds.size === 0) return [];

        const placeholders = Array.from(eventIds).map(() => '?').join(', ');
        const params = Array.from(eventIds);
        params.push(limit);

        return new Promise((resolve, reject) => {
            this.db.all(
                `SELECT *
                 FROM square_payment_events
                 WHERE resource_id IN (${placeholders})
                 ORDER BY created_at DESC, id DESC
                 LIMIT ?`,
                params,
                (err, rows) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(rows || []);
                    }
                }
            );
        });
    }

    async recordSquarePaymentEvent(payload = {}) {
        const externalEventId = String(payload.external_event_id || '').trim();
        if (!externalEventId) return { inserted: false };
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT OR IGNORE INTO square_payment_events (
                    external_event_id, event_type, resource_id, status, payload
                )
                VALUES (?, ?, ?, ?, ?)
            `;
            this.db.run(
                sql,
                [
                    externalEventId,
                    payload.event_type || null,
                    payload.resource_id || null,
                    payload.status || null,
                    payload.payload ? JSON.stringify(payload.payload) : null,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve({ inserted: (this.changes || 0) > 0 });
                    }
                }
            );
        });
    }

    async reserveProviderEventIdempotency(payload = {}) {
        const source = String(payload.source || '').trim();
        const payloadHash = String(payload.payload_hash || '').trim();
        const eventKey = String(payload.event_key || `${source}:${payloadHash}`).trim();
        if (!source || !payloadHash || !eventKey) {
            return { reserved: false };
        }
        const ttlMs = Number(payload.ttl_ms);
        const ttlSecondsRaw = Number.isFinite(ttlMs) && ttlMs > 0
            ? Math.ceil(ttlMs / 1000)
            : 300;
        const ttlSeconds = Math.max(1, Math.min(24 * 60 * 60, ttlSecondsRaw));

        return new Promise((resolve, reject) => {
            const cleanupSql = `
                DELETE FROM provider_event_idempotency
                WHERE expires_at <= CURRENT_TIMESTAMP
            `;
            const insertSql = `
                INSERT OR IGNORE INTO provider_event_idempotency (
                    event_key, source, payload_hash, expires_at
                )
                VALUES (?, ?, ?, datetime('now', '+' || ? || ' seconds'))
            `;

            this.db.run(cleanupSql, (cleanupErr) => {
                if (cleanupErr) {
                    reject(cleanupErr);
                    return;
                }
                this.db.run(
                    insertSql,
                    [eventKey, source, payloadHash, ttlSeconds],
                    function(err) {
                        if (err) {
                            reject(err);
                        } else {
                            resolve({ reserved: (this.changes || 0) > 0 });
                        }
                    }
                );
            });
        });
    }

    async releaseProviderEventIdempotency(payload = {}) {
        const eventKey = String(payload.event_key || '').trim();
        if (!eventKey) return 0;
        return new Promise((resolve, reject) => {
            this.db.run(
                'DELETE FROM provider_event_idempotency WHERE event_key = ?',
                [eventKey],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes || 0);
                    }
                }
            );
        });
    }

    async setSpekoHumanBrokerOwner(payload = {}) {
        const brokerId = String(payload.broker_id || '').trim();
        const telegramUserId = String(payload.telegram_user_id || '').trim();
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(brokerId) || !/^\d{1,24}$/.test(telegramUserId)) {
            throw new Error('speko_broker_owner_invalid');
        }
        return new Promise((resolve, reject) => this.db.run(
            `INSERT INTO speko_human_broker_owners(broker_id,telegram_user_id,assigned_by)
             VALUES(?,?,?) ON CONFLICT(broker_id) DO UPDATE SET telegram_user_id=excluded.telegram_user_id,
             assigned_by=excluded.assigned_by,updated_at=CURRENT_TIMESTAMP`,
            [brokerId, telegramUserId, String(payload.assigned_by || '').slice(0, 80) || null],
            function(err) {
                if (err) reject(err);
                else resolve({ broker_id: brokerId, telegram_user_id: telegramUserId });
            },
        ));
    }

    async getSpekoHumanBrokerOwner(payload = {}) {
        const telegramUserId = String(payload.telegram_user_id || '').trim();
        const brokerId = String(payload.broker_id || '').trim();
        if (!telegramUserId && !brokerId) return null;
        const column = telegramUserId ? 'telegram_user_id' : 'broker_id';
        const value = telegramUserId || brokerId;
        return new Promise((resolve, reject) => this.db.get(
            `SELECT broker_id,telegram_user_id,assigned_by,created_at,updated_at FROM speko_human_broker_owners WHERE ${column}=?`,
            [value], (err, row) => err ? reject(err) : resolve(row || null),
        ));
    }

    async deleteSpekoHumanBrokerOwner(payload = {}) {
        const brokerId = String(payload.broker_id || '').trim();
        if (!brokerId) return 0;
        return new Promise((resolve, reject) => this.db.run(
            'DELETE FROM speko_human_broker_owners WHERE broker_id=?', [brokerId],
            function(err) { if (err) reject(err); else resolve(this.changes || 0); },
        ));
    }

    async isSpekoHumanCallOwnedByBroker(payload = {}) {
        const callId = String(payload.call_id || '').trim();
        const brokerId = String(payload.broker_id || '').trim();
        if (!callId || !brokerId) return false;
        return new Promise((resolve, reject) => this.db.get(
            'SELECT 1 AS owned FROM speko_human_call_legs WHERE call_id=? AND broker_id=? LIMIT 1',
            [callId, brokerId], (err, row) => err ? reject(err) : resolve(Boolean(row)),
        ));
    }

    async startSpekoHumanCallControlAudit(payload = {}) {
        const operation = String(payload.operation || '').trim().slice(0, 80);
        if (!operation) throw new Error('speko_audit_operation_required');
        const clean = (value, max) => String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) || null;
        const actorSource = ['named_admin_token', 'miniapp_session'].includes(payload.actor_source)
            ? payload.actor_source : 'shared_admin_token';
        return new Promise((resolve, reject) => this.db.run(
            `INSERT INTO speko_human_call_control_audit(operation,call_id,control_id,scope_id,status,actor_hint,actor_source,request_id)
             VALUES(?,?,?,?, 'started',?,?,?)`,
            [operation, clean(payload.call_id, 180), clean(payload.control_id, 512), clean(payload.scope_id, 180), clean(payload.actor_hint, 120), actorSource, clean(payload.request_id, 180)],
            function(err) { if (err) reject(err); else resolve(this.lastID); },
        ));
    }

    async finishSpekoHumanCallControlAudit(payload = {}) {
        const id = Number(payload.id);
        if (!Number.isSafeInteger(id) || id < 1) return 0;
        const status = payload.status === 'succeeded' ? 'succeeded' : 'failed';
        const errorCode = status === 'failed'
            ? String(payload.error_code || 'speko_call_control_failed').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 100)
            : null;
        return new Promise((resolve, reject) => this.db.run(
            `UPDATE speko_human_call_control_audit SET status=?,error_code=?,call_id=COALESCE(?,call_id),completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='started'`,
            [status, errorCode, payload.call_id ? String(payload.call_id).slice(0, 180) : null, id],
            function(err) { if (err) reject(err); else resolve(this.changes || 0); },
        ));
    }

    async listSpekoHumanCallControlAudit(payload = {}) {
        const limit = Math.max(1, Math.min(200, Number(payload.limit) || 50));
        const callId = String(payload.call_id || '').trim();
        return new Promise((resolve, reject) => this.db.all(
            `SELECT id,operation,call_id,control_id,scope_id,status,error_code,actor_hint,actor_source,request_id,created_at,completed_at
             FROM speko_human_call_control_audit ${callId ? 'WHERE call_id=?' : ''}
             ORDER BY id DESC LIMIT ?`,
            callId ? [callId, limit] : [limit],
            (err, rows) => err ? reject(err) : resolve(rows || []),
        ));
    }

    async saveSpekoHumanCall(payload = {}) {
        const call = payload.call && typeof payload.call === 'object' ? payload.call : payload;
        const callId = String(call.id || call.callId || payload.call_id || '').trim();
        if (!callId) throw new Error('speko_human_call_id_required');
        const legs = Array.isArray(call.legs) ? call.legs : [];
        const iso = (value) => value ? String(value).slice(0, 64) : null;
        await new Promise((resolve, reject) => this.db.run(
            `INSERT INTO speko_human_calls (call_id,direction,status,answered_at,ended_at,end_reason,created_at,updated_at)
             VALUES (?,?,?,?,?,?,COALESCE(?,CURRENT_TIMESTAMP),CURRENT_TIMESTAMP)
             ON CONFLICT(call_id) DO UPDATE SET direction=excluded.direction,status=excluded.status,
             answered_at=COALESCE(excluded.answered_at,speko_human_calls.answered_at),
             ended_at=COALESCE(excluded.ended_at,speko_human_calls.ended_at),
             end_reason=COALESCE(excluded.end_reason,speko_human_calls.end_reason),updated_at=CURRENT_TIMESTAMP`,
            [callId, call.direction || null, call.status || null, iso(call.answeredAt), iso(call.endedAt),
             call.endReason ? String(call.endReason).slice(0, 120) : null, iso(call.createdAt)],
            (err) => err ? reject(err) : resolve(),
        ));
        for (const leg of legs) {
            const controlId = String(leg.controlId || '').trim();
            if (!controlId) continue;
            await new Promise((resolve, reject) => this.db.run(
                `INSERT INTO speko_human_call_legs (control_id,call_id,kind,direction,status,broker_id,muted,on_hold,answered_at,ended_at,end_reason)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(control_id) DO UPDATE SET call_id=excluded.call_id,
                 kind=excluded.kind,direction=excluded.direction,status=excluded.status,broker_id=excluded.broker_id,
                 muted=excluded.muted,on_hold=excluded.on_hold,answered_at=COALESCE(excluded.answered_at,speko_human_call_legs.answered_at),
                 ended_at=COALESCE(excluded.ended_at,speko_human_call_legs.ended_at),end_reason=COALESCE(excluded.end_reason,speko_human_call_legs.end_reason),updated_at=CURRENT_TIMESTAMP`,
                [controlId, callId, leg.kind || null, leg.direction || null, leg.status || null,
                 leg.brokerId || null, leg.muted ? 1 : 0, leg.onHold ? 1 : 0, iso(leg.answeredAt), iso(leg.endedAt),
                 leg.endReason ? String(leg.endReason).slice(0, 120) : null],
                (err) => err ? reject(err) : resolve(),
            ));
        }
        return this.getSpekoHumanCall({ call_id: callId });
    }

    async getSpekoHumanCall(payload = {}) {
        const callId = String(payload.call_id || payload.callId || '').trim();
        if (!callId) return null;
        const call = await new Promise((resolve, reject) => this.db.get(
            'SELECT * FROM speko_human_calls WHERE call_id=?', [callId], (err, row) => err ? reject(err) : resolve(row || null),
        ));
        if (!call) return null;
        call.legs = await new Promise((resolve, reject) => this.db.all(
            'SELECT * FROM speko_human_call_legs WHERE call_id=? ORDER BY control_id', [callId], (err, rows) => err ? reject(err) : resolve(rows || []),
        ));
        return call;
    }

    async getSpekoHumanCallLeg(payload = {}) {
        const controlId = String(payload.control_id || payload.controlId || '').trim();
        if (!controlId) return null;
        return new Promise((resolve, reject) => this.db.get(
            'SELECT * FROM speko_human_call_legs WHERE control_id=?', [controlId], (err, row) => err ? reject(err) : resolve(row || null),
        ));
    }

    async recordSpekoHumanCallEvent(payload = {}) {
        const eventId = String(payload.event_id || payload.eventId || '').trim();
        const callId = String(payload.call_id || payload.callId || '').trim();
        const eventType = String(payload.event_type || payload.eventType || '').trim().slice(0, 100);
        if (!eventId || !callId || !eventType) throw new Error('speko_human_event_identifiers_required');
        const safe = {};
        for (const key of ['status', 'mode', 'transfer_id', 'failure_cause', 'reason']) {
            const value = payload.details?.[key];
            if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') safe[key] = String(value).slice(0, 120);
        }
        const inserted = await new Promise((resolve, reject) => this.db.run(
            `INSERT OR IGNORE INTO speko_human_call_events(event_id,call_id,control_id,event_type,occurred_at,source,safe_details)
             VALUES(?,?,?,?,?,?,?)`,
            [eventId, callId, payload.control_id || payload.controlId || null, eventType,
             payload.occurred_at || payload.occurredAt || null, payload.source || 'webhook', JSON.stringify(safe)],
            function(err) { if (err) reject(err); else resolve((this.changes || 0) > 0); },
        ));
        if (inserted) {
            const occurredAt = payload.occurred_at || payload.occurredAt || null;
            const statusByType = {
                'call.initiated': 'initiating', 'call.ringing': 'ringing', 'call.answered': 'active',
                'call.bridged': 'active', 'call.hold': 'held', 'call.unhold': 'active',
                'call.hangup': 'ended', 'call.leg.hangup': 'ended', 'call.transfer.failed': 'active',
            };
            const status = statusByType[eventType];
            if (status) {
                await new Promise((resolve, reject) => this.db.run(
                    `UPDATE speko_human_calls SET status=?,latest_event_at=?,latest_event_id=?,updated_at=CURRENT_TIMESTAMP
                     WHERE call_id=? AND (latest_event_at IS NULL OR (? IS NOT NULL AND latest_event_at<=?))`,
                    [status, occurredAt, eventId, callId, occurredAt, occurredAt], (err) => err ? reject(err) : resolve(),
                ));
                if (payload.control_id || payload.controlId) {
                    await new Promise((resolve, reject) => this.db.run(
                        `UPDATE speko_human_call_legs SET status=?,latest_event_at=?,updated_at=CURRENT_TIMESTAMP
                         WHERE control_id=? AND (latest_event_at IS NULL OR (? IS NOT NULL AND latest_event_at<=?))`,
                        [status, occurredAt, payload.control_id || payload.controlId, occurredAt, occurredAt],
                        (err) => err ? reject(err) : resolve(),
                    ));
                }
            }
        }
        return { inserted };
    }

    async enqueueSpekoWebhookInbox(payload = {}) {
        const eventId = String(payload.event_id || '').trim();
        const eventType = String(payload.event_type || '').trim().toLowerCase();
        const payloadJson = typeof payload.payload_json === 'string'
            ? payload.payload_json
            : JSON.stringify(payload.payload || {});
        if (!eventId || eventId.length > 512 || !eventType || Buffer.byteLength(payloadJson || '', 'utf8') > 262144) {
            throw new Error('speko_webhook_inbox_payload_invalid');
        }
        const sequence = Number(payload.sequence_number);
        return new Promise((resolve, reject) => {
            this.db.run(
                `INSERT OR IGNORE INTO speko_webhook_inbox (
                    event_id,event_type,session_id,request_id,sequence_number,payload_json
                ) VALUES (?,?,?,?,?,?)`,
                [eventId, eventType, String(payload.session_id || '').slice(0, 256) || null,
                    String(payload.request_id || '').slice(0, 80) || null,
                    Number.isSafeInteger(sequence) && sequence > 0 ? sequence : null, payloadJson],
                function(err) {
                    if (err) reject(err);
                    else resolve({ inserted: (this.changes || 0) > 0 });
                },
            );
        });
    }

    async claimSpekoWebhookInboxEvent(eventId, leaseSeconds = 30) {
        const key = String(eventId || '').trim();
        if (!key) return null;
        const lease = Math.max(5, Math.min(Math.floor(Number(leaseSeconds) || 30), 300));
        const leaseToken = randomUUID();
        const database = this.db;
        return new Promise((resolve, reject) => {
            database.run(
                `UPDATE speko_webhook_inbox
                 SET status='processing', attempts=attempts+1,
                     lease_until=datetime('now', ?), lease_token=?, updated_at=CURRENT_TIMESTAMP
                 WHERE event_id=? AND (
                    (status IN ('pending','retry') AND next_attempt_at<=CURRENT_TIMESTAMP) OR
                    (status='processing' AND lease_until<=CURRENT_TIMESTAMP)
                 )`,
                [`+${lease} seconds`, leaseToken, key],
                function(err) {
                    if (err) return reject(err);
                    if (!(this.changes || 0)) return resolve(null);
                    database.get('SELECT * FROM speko_webhook_inbox WHERE event_id=?', [key], (selectError, row) => {
                        if (selectError) return reject(selectError);
                        if (!row || row.status !== 'processing') return resolve(null);
                        try { row.payload = JSON.parse(row.payload_json); } catch { row.payload = null; }
                        resolve(row);
                    });
                },
            );
        });
    }

    async leaseNextSpekoWebhookInboxEvent(leaseSeconds = 30) {
        const candidate = await new Promise((resolve, reject) => this.db.get(
            `SELECT event_id FROM speko_webhook_inbox
             WHERE ((status IN ('pending','retry') AND next_attempt_at<=CURRENT_TIMESTAMP) OR
                    (status='processing' AND lease_until<=CURRENT_TIMESTAMP))
             ORDER BY COALESCE(sequence_number, 0), received_at LIMIT 1`,
            (err, row) => err ? reject(err) : resolve(row || null),
        ));
        return candidate ? this.claimSpekoWebhookInboxEvent(candidate.event_id, leaseSeconds) : null;
    }

    async renewSpekoWebhookInboxEventLease(eventId, leaseToken, leaseSeconds = 30) {
        const key = String(eventId || '').trim();
        const token = String(leaseToken || '').trim();
        if (!key || !token) return 0;
        const lease = Math.max(5, Math.min(Math.floor(Number(leaseSeconds) || 30), 300));
        return new Promise((resolve, reject) => this.db.run(
            `UPDATE speko_webhook_inbox
             SET lease_until=datetime('now', ?), updated_at=CURRENT_TIMESTAMP
             WHERE event_id=? AND status='processing' AND lease_token=?`,
            [`+${lease} seconds`, key, token],
            function(err) { err ? reject(err) : resolve(this.changes || 0); },
        ));
    }

    async completeSpekoWebhookInboxEvent(eventId, leaseToken) {
        const key = String(eventId || '').trim();
        const token = String(leaseToken || '').trim();
        if (!key || !token) return 0;
        return new Promise((resolve, reject) => this.db.run(
            `UPDATE speko_webhook_inbox SET status='processed', processed_at=CURRENT_TIMESTAMP,
             lease_until=NULL,lease_token=NULL,last_error_code=NULL,updated_at=CURRENT_TIMESTAMP
             WHERE event_id=? AND status='processing' AND lease_token=?`,
            [key, token], function(err) { err ? reject(err) : resolve(this.changes || 0); },
        ));
    }

    async retrySpekoWebhookInboxEvent(eventId, errorCode, maxAttempts = 8, options = {}) {
        const key = String(eventId || '').trim();
        const leaseToken = String(options?.leaseToken || '').trim();
        if (!key || !leaseToken) return null;
        const row = await new Promise((resolve, reject) => this.db.get(
            `SELECT attempts FROM speko_webhook_inbox
             WHERE event_id=? AND status='processing' AND lease_token=?`, [key, leaseToken],
            (err, value) => err ? reject(err) : resolve(value || null),
        ));
        if (!row) return null;
        const deadLetter = Number(row.attempts) >= Math.max(1, Number(maxAttempts) || 8);
        const baseDelay = Math.min(300, 2 ** Math.min(Number(row.attempts) || 1, 8));
        const randomValue = typeof options?.random === 'function' ? Number(options.random()) : Math.random();
        const random = Number.isFinite(randomValue) ? Math.max(0, Math.min(1, randomValue)) : 0.5;
        const jitterRatio = Number.isFinite(Number(options?.jitterRatio))
            ? Math.max(0, Math.min(0.5, Number(options.jitterRatio)))
            : 0.2;
        const delay = Math.max(1, Math.min(300,
            Math.round(baseDelay * (1 + ((random * 2) - 1) * jitterRatio))));
        const updated = await new Promise((resolve, reject) => this.db.run(
            `UPDATE speko_webhook_inbox SET status=?, next_attempt_at=datetime('now', ?),
             lease_until=NULL,lease_token=NULL,last_error_code=?,updated_at=CURRENT_TIMESTAMP
             WHERE event_id=? AND status='processing' AND lease_token=?`,
            [deadLetter ? 'dead_letter' : 'retry', `+${delay} seconds`, String(errorCode || 'speko_webhook_processing_failed').slice(0, 80), key, leaseToken],
            function(err) { err ? reject(err) : resolve(this.changes || 0); },
        ));
        if (!updated) return null;
        return {
            status: deadLetter ? 'dead_letter' : 'retry',
            attempts: Number(row.attempts),
            next_attempt_seconds: deadLetter ? null : delay,
        };
    }

    async listSpekoWebhookInbox(payload = {}) {
        const status = String(payload.status || '').trim();
        const requestId = String(payload.request_id || '').trim().slice(0, 80);
        const limit = Math.max(1, Math.min(Number(payload.limit) || 50, 200));
        const params = [];
        let where = '';
        const clauses = [];
        if (['pending','processing','retry','processed','dead_letter'].includes(status)) {
            clauses.push('status=?');
            params.push(status);
        }
        if (requestId) {
            clauses.push('request_id=?');
            params.push(requestId);
        }
        if (clauses.length) where = `WHERE ${clauses.join(' AND ')}`;
        params.push(limit);
        return new Promise((resolve, reject) => this.db.all(
            `SELECT event_id,event_type,session_id,request_id,sequence_number,status,attempts,next_attempt_at,
             last_error_code,received_at,processed_at,updated_at FROM speko_webhook_inbox
             ${where} ORDER BY received_at DESC LIMIT ?`,
            params, (err, rows) => err ? reject(err) : resolve(rows || []),
        ));
    }

    async getSpekoReleaseReadinessCounts() {
        const [attemptRows, inboxRows, sequenceRows] = await Promise.all([
            new Promise((resolve, reject) => this.db.all(
                `SELECT status, COUNT(*) AS count FROM outbound_call_idempotency
                 WHERE provider='speko' GROUP BY status`,
                (err, rows) => err ? reject(err) : resolve(rows || []),
            )),
            new Promise((resolve, reject) => this.db.all(
                `SELECT status, COUNT(*) AS count FROM speko_webhook_inbox GROUP BY status`,
                (err, rows) => err ? reject(err) : resolve(rows || []),
            )),
            new Promise((resolve, reject) => this.db.get(
                `SELECT
                    SUM(CASE WHEN status='webhook_sequence_gap' THEN 1 ELSE 0 END) AS observed_24h,
                    SUM(CASE WHEN status='webhook_sequence_gap_reconciliation_failed' THEN 1 ELSE 0 END) AS reconciliation_failures_24h,
                    MAX(CASE WHEN status='webhook_sequence_gap' THEN timestamp ELSE NULL END) AS last_observed_at
                 FROM service_health_logs
                 WHERE service_name='speko'
                   AND status IN ('webhook_sequence_gap','webhook_sequence_gap_reconciliation_failed')
                   AND timestamp >= datetime('now','-24 hours')`,
                (err, row) => err ? reject(err) : resolve(row || {}),
            )),
        ]);
        const attempts = { pending: 0, completed: 0, failed: 0 };
        const webhookInbox = { pending: 0, processing: 0, retry: 0, processed: 0, dead_letter: 0 };
        for (const row of attemptRows) {
            if (Object.prototype.hasOwnProperty.call(attempts, row.status)) {
                attempts[row.status] = Number(row.count) || 0;
            }
        }
        for (const row of inboxRows) {
            if (Object.prototype.hasOwnProperty.call(webhookInbox, row.status)) {
                webhookInbox[row.status] = Number(row.count) || 0;
            }
        }
        return {
            outbound_attempts: attempts,
            webhook_inbox: webhookInbox,
            sequence_gaps: {
                period_hours: 24,
                observed: Number(sequenceRows?.observed_24h) || 0,
                reconciliation_failures: Number(sequenceRows?.reconciliation_failures_24h) || 0,
                last_observed_at: typeof sequenceRows?.last_observed_at === 'string'
                    ? sequenceRows.last_observed_at
                    : null,
            },
        };
    }

    async getSpekoSupportReference(requestId) {
        const reference = String(requestId || '').trim();
        if (!/^[A-Za-z0-9._:-]{1,80}$/.test(reference)) {
            throw new Error('speko_support_reference_invalid');
        }
        const [callRows, callCountRow, webhookRows, webhookCountRow] = await Promise.all([
            new Promise((resolve, reject) => this.db.all(
                `SELECT c.call_sid AS call_id, c.status AS call_status, created.timestamp AS created_at,
                    json_extract(created.data, '$.provider_metadata.speko_session_id') AS session_id,
                    attempt.status AS attempt_status, attempt.updated_at AS attempt_updated_at,
                    (SELECT json_extract(reconciliation.data, '$.outcome')
                     FROM call_states reconciliation
                     WHERE reconciliation.call_sid=c.call_sid AND reconciliation.state='speko_reconciliation'
                       AND json_valid(reconciliation.data)
                     ORDER BY reconciliation.sequence_number DESC LIMIT 1) AS reconciliation_status,
                    (SELECT json_extract(reconciliation.data, '$.attempted_at')
                     FROM call_states reconciliation
                     WHERE reconciliation.call_sid=c.call_sid AND reconciliation.state='speko_reconciliation'
                       AND json_valid(reconciliation.data)
                     ORDER BY reconciliation.sequence_number DESC LIMIT 1) AS reconciliation_attempted_at,
                    (SELECT json_extract(reconciliation.data, '$.reconciled_at')
                     FROM call_states reconciliation
                     WHERE reconciliation.call_sid=c.call_sid AND reconciliation.state='speko_reconciliation'
                       AND json_valid(reconciliation.data)
                     ORDER BY reconciliation.sequence_number DESC LIMIT 1) AS reconciled_at
                 FROM calls c
                 JOIN call_states created ON created.call_sid=c.call_sid AND created.state='call_created'
                 LEFT JOIN outbound_call_idempotency attempt
                   ON attempt.call_sid=c.call_sid AND attempt.provider='speko'
                 WHERE json_valid(created.data)
                   AND json_extract(created.data, '$.provider')='speko'
                   AND (json_extract(created.data, '$.request_id')=?
                     OR json_extract(created.data, '$.provider_metadata.request_id')=?)
                 ORDER BY created.sequence_number DESC
                 LIMIT 6`,
                [reference, reference],
                (error, rows) => error ? reject(error) : resolve(rows || []),
            )),
            new Promise((resolve, reject) => this.db.get(
                `SELECT COUNT(DISTINCT c.call_sid) AS count
                 FROM calls c
                 JOIN call_states created ON created.call_sid=c.call_sid AND created.state='call_created'
                 WHERE json_valid(created.data)
                   AND json_extract(created.data, '$.provider')='speko'
                   AND (json_extract(created.data, '$.request_id')=?
                     OR json_extract(created.data, '$.provider_metadata.request_id')=?)`,
                [reference, reference],
                (error, row) => error ? reject(error) : resolve(row || {}),
            )),
            new Promise((resolve, reject) => this.db.all(
                `SELECT event_id, event_type, session_id, status, attempts,
                    received_at, processed_at, updated_at
                 FROM speko_webhook_inbox
                 WHERE request_id=?
                 ORDER BY received_at DESC
                 LIMIT 11`,
                [reference],
                (error, rows) => error ? reject(error) : resolve(rows || []),
            )),
            new Promise((resolve, reject) => this.db.get(
                `SELECT COUNT(*) AS count FROM speko_webhook_inbox WHERE request_id=?`,
                [reference],
                (error, row) => error ? reject(error) : resolve(row || {}),
            )),
        ]);
        return {
            calls: callRows,
            call_count: Number(callCountRow.count) || 0,
            webhook_events: webhookRows,
            webhook_event_count: Number(webhookCountRow.count) || 0,
        };
    }

    async getSpekoWebhookInboxEvent(eventId) {
        const key = String(eventId || '').trim().slice(0, 512);
        if (!key) return null;
        return new Promise((resolve, reject) => this.db.get(
            `SELECT event_id,event_type,session_id,request_id,sequence_number,status,attempts,
                    next_attempt_at,last_error_code,received_at,processed_at,updated_at
             FROM speko_webhook_inbox WHERE event_id=?`,
            [key],
            (err, row) => err ? reject(err) : resolve(row || null),
        ));
    }

    async replaySpekoWebhookInboxEvent(eventId) {
        const key = String(eventId || '').trim();
        if (!key) return 0;
        return new Promise((resolve, reject) => this.db.run(
            `UPDATE speko_webhook_inbox SET status='pending',attempts=0,next_attempt_at=CURRENT_TIMESTAMP,
             lease_until=NULL,lease_token=NULL,last_error_code=NULL,processed_at=NULL,updated_at=CURRENT_TIMESTAMP
             WHERE event_id=? AND status='dead_letter'`,
            [key], function(err) { err ? reject(err) : resolve(this.changes || 0); },
        ));
    }

    async pruneSpekoWebhookInbox() {
        return new Promise((resolve, reject) => this.db.run(
            `DELETE FROM speko_webhook_inbox
             WHERE (status='processed' AND processed_at < datetime('now','-7 days'))
                OR (status='dead_letter' AND received_at < datetime('now','-30 days'))`,
            function(err) { err ? reject(err) : resolve(this.changes || 0); },
        ));
    }

    async enqueueProviderWebhookInbox(event = {}) {
        const provider = String(event.provider || '').trim().toLowerCase();
        const accountScope = String(event.account_scope || 'default').trim().slice(0, 128) || 'default';
        const eventId = String(event.event_id || '').trim();
        const eventType = String(event.event_type || '').trim().toLowerCase();
        const callId = String(event.call_id || '').trim().slice(0, 128) || null;
        const payload = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
            ? event.payload
            : null;
        if (!/^[a-z0-9_-]{2,32}$/.test(provider) || !eventId || eventId.length > 128 || !eventType || eventType.length > 80 || !payload) {
            throw new Error('provider_webhook_inbox_event_invalid');
        }
        const payloadJson = JSON.stringify(payload);
        if (Buffer.byteLength(payloadJson, 'utf8') > 32768) {
            throw new Error('provider_webhook_inbox_payload_too_large');
        }
        const payloadHash = String(event.payload_hash || '').trim();
        if (!/^[a-f0-9]{64}$/.test(payloadHash)) {
            throw new Error('provider_webhook_inbox_payload_hash_invalid');
        }
        return new Promise((resolve, reject) => this.db.run(
            `INSERT OR IGNORE INTO provider_webhook_inbox
             (provider,account_scope,event_id,call_id,event_type,payload_json,payload_hash)
             VALUES (?,?,?,?,?,?,?)`,
            [provider, accountScope, eventId, callId, eventType, payloadJson, payloadHash],
            function(err) {
                if (err) return reject(err);
                resolve({ inserted: (this.changes || 0) > 0 });
            },
        ));
    }

    async leaseNextProviderWebhookInboxEvent(leaseSeconds = 30) {
        const lease = Math.max(5, Math.min(Math.floor(Number(leaseSeconds) || 30), 300));
        const leaseToken = randomUUID();
        return new Promise((resolve, reject) => {
            this.db.run(
                `UPDATE provider_webhook_inbox
                 SET status='processing',attempts=attempts+1,
                     lease_until=datetime('now', ?),lease_token=?,updated_at=CURRENT_TIMESTAMP
                 WHERE id=(
                    SELECT ready.id FROM provider_webhook_inbox AS ready
                    WHERE ((ready.status IN ('pending','retry') AND ready.next_attempt_at<=CURRENT_TIMESTAMP)
                       OR (ready.status='processing' AND ready.lease_until<=CURRENT_TIMESTAMP))
                      AND (ready.call_id IS NULL OR NOT EXISTS (
                        SELECT 1 FROM provider_webhook_inbox AS earlier
                        WHERE earlier.provider=ready.provider AND earlier.account_scope=ready.account_scope
                          AND earlier.call_id=ready.call_id AND earlier.id<ready.id AND earlier.status<>'processed'
                      ))
                    ORDER BY ready.received_at,ready.id LIMIT 1
                 ) AND ((status IN ('pending','retry') AND next_attempt_at<=CURRENT_TIMESTAMP)
                     OR (status='processing' AND lease_until<=CURRENT_TIMESTAMP))`,
                [`+${lease} seconds`, leaseToken],
                (err) => {
                    if (err) return reject(err);
                    this.db.get(
                        `SELECT id,provider,account_scope,event_id,call_id,event_type,payload_json,status,
                                attempts,next_attempt_at,lease_until,lease_token,last_error_code,received_at
                         FROM provider_webhook_inbox WHERE lease_token=? AND status='processing'`,
                        [leaseToken],
                        (selectError, row) => {
                            if (selectError) return reject(selectError);
                            if (!row) return resolve(null);
                            try { row.payload = JSON.parse(row.payload_json); } catch (_) { row.payload = null; }
                            resolve(row);
                        },
                    );
                },
            );
        });
    }

    async renewProviderWebhookInboxEventLease(eventId, leaseToken, leaseSeconds = 30) {
        const id = Number(eventId);
        const token = String(leaseToken || '').trim();
        if (!Number.isSafeInteger(id) || id < 1 || !token) return 0;
        const lease = Math.max(5, Math.min(Math.floor(Number(leaseSeconds) || 30), 300));
        return new Promise((resolve, reject) => this.db.run(
            `UPDATE provider_webhook_inbox SET lease_until=datetime('now', ?),updated_at=CURRENT_TIMESTAMP
             WHERE id=? AND status='processing' AND lease_token=?`,
            [`+${lease} seconds`, id, token],
            function(err) { err ? reject(err) : resolve(this.changes || 0); },
        ));
    }

    async completeProviderWebhookInboxEvent(eventId, leaseToken) {
        const id = Number(eventId);
        const token = String(leaseToken || '').trim();
        if (!Number.isSafeInteger(id) || id < 1 || !token) return 0;
        return new Promise((resolve, reject) => this.db.run(
            `UPDATE provider_webhook_inbox SET status='processed',processed_at=CURRENT_TIMESTAMP,
             lease_until=NULL,lease_token=NULL,last_error_code=NULL,updated_at=CURRENT_TIMESTAMP
             WHERE id=? AND status='processing' AND lease_token=?`,
            [id, token], function(err) { err ? reject(err) : resolve(this.changes || 0); },
        ));
    }

    async retryProviderWebhookInboxEvent(eventId, errorCode, maxAttempts = 8, options = {}) {
        const id = Number(eventId);
        const token = String(options?.leaseToken || '').trim();
        if (!Number.isSafeInteger(id) || id < 1 || !token) return null;
        const row = await new Promise((resolve, reject) => this.db.get(
            `SELECT attempts FROM provider_webhook_inbox WHERE id=? AND status='processing' AND lease_token=?`,
            [id, token], (err, value) => err ? reject(err) : resolve(value || null),
        ));
        if (!row) return null;
        const deadLetter = Number(row.attempts) >= Math.max(1, Number(maxAttempts) || 8);
        const baseDelay = Math.min(300, 2 ** Math.min(Number(row.attempts) || 1, 8));
        const randomValue = typeof options?.random === 'function' ? Number(options.random()) : Math.random();
        const random = Number.isFinite(randomValue) ? Math.max(0, Math.min(1, randomValue)) : 0.5;
        const jitterRatio = Number.isFinite(Number(options?.jitterRatio))
            ? Math.max(0, Math.min(0.5, Number(options.jitterRatio)))
            : 0.2;
        const delay = Math.max(1, Math.min(300,
            Math.round(baseDelay * (1 + ((random * 2) - 1) * jitterRatio))));
        const safeErrorCode = String(errorCode || 'provider_webhook_processing_failed')
            .toLowerCase().replace(/[^a-z0-9_.-]/g, '_').slice(0, 80);
        const updated = await new Promise((resolve, reject) => this.db.run(
            `UPDATE provider_webhook_inbox SET status=?,next_attempt_at=datetime('now',?),
             lease_until=NULL,lease_token=NULL,last_error_code=?,updated_at=CURRENT_TIMESTAMP
             WHERE id=? AND status='processing' AND lease_token=?`,
            [deadLetter ? 'dead_letter' : 'retry', `+${delay} seconds`, safeErrorCode, id, token],
            function(err) { err ? reject(err) : resolve(this.changes || 0); },
        ));
        return updated ? { status: deadLetter ? 'dead_letter' : 'retry', attempts: Number(row.attempts), next_attempt_seconds: deadLetter ? null : delay } : null;
    }

    async listProviderWebhookInbox(payload = {}) {
        const allowedStatuses = new Set(['pending', 'processing', 'retry', 'processed', 'dead_letter']);
        const status = String(payload.status || '').trim().toLowerCase();
        const provider = String(payload.provider || '').trim().toLowerCase();
        const limit = Math.max(1, Math.min(Number(payload.limit) || 50, 200));
        const clauses = [];
        const params = [];
        if (allowedStatuses.has(status)) { clauses.push('status=?'); params.push(status); }
        if (/^[a-z0-9_-]{2,32}$/.test(provider)) { clauses.push('provider=?'); params.push(provider); }
        params.push(limit);
        return new Promise((resolve, reject) => this.db.all(
            `SELECT id,provider,account_scope,event_id,call_id,event_type,status,attempts,next_attempt_at,
                    last_error_code,received_at,processed_at,updated_at
             FROM provider_webhook_inbox ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
             ORDER BY received_at DESC,id DESC LIMIT ?`,
            params, (err, rows) => err ? reject(err) : resolve(rows || []),
        ));
    }

    async replayProviderWebhookInboxEvent(eventId) {
        const id = Number(eventId);
        if (!Number.isSafeInteger(id) || id < 1) return 0;
        return new Promise((resolve, reject) => this.db.run(
            `UPDATE provider_webhook_inbox SET status='pending',attempts=0,next_attempt_at=CURRENT_TIMESTAMP,
             lease_until=NULL,lease_token=NULL,last_error_code=NULL,processed_at=NULL,updated_at=CURRENT_TIMESTAMP
             WHERE id=? AND status='dead_letter'`,
            [id], function(err) { err ? reject(err) : resolve(this.changes || 0); },
        ));
    }

    async pruneProviderWebhookInbox() {
        return new Promise((resolve, reject) => this.db.run(
            `DELETE FROM provider_webhook_inbox
             WHERE (status='processed' AND processed_at < datetime('now','-7 days'))
                OR (status='dead_letter' AND received_at < datetime('now','-30 days'))`,
            function(err) { err ? reject(err) : resolve(this.changes || 0); },
        ));
    }

    async advanceSpekoCallSequence(payload = {}) {
        const callSid = String(payload.call_sid || '').trim();
        const sequence = Number(payload.sequence_number);
        if (!callSid || !Number.isSafeInteger(sequence) || sequence < 1) {
            return { advanced: false };
        }
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO speko_call_sequences (call_sid, sequence_number, updated_at)
                VALUES (?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(call_sid) DO UPDATE SET
                    sequence_number = excluded.sequence_number,
                    updated_at = CURRENT_TIMESTAMP
                WHERE excluded.sequence_number > speko_call_sequences.sequence_number
            `;
            this.db.run(sql, [callSid, sequence], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ advanced: (this.changes || 0) > 0 });
                }
            });
        });
    }

    async getSpekoCallSequence(payload = {}) {
        const callSid = String(payload.call_sid || '').trim();
        if (!callSid) return 0;
        return new Promise((resolve, reject) => {
            this.db.get(
                'SELECT sequence_number FROM speko_call_sequences WHERE call_sid = ?',
                [callSid],
                (err, row) => {
                    if (err) reject(err);
                    else resolve(Number(row?.sequence_number) || 0);
                }
            );
        });
    }

    async claimSpekoReconciliation(payload = {}) {
        const callSid = String(payload.call_sid || '').trim();
        const leaseSeconds = Math.max(30, Math.min(300, Number(payload.lease_seconds) || 90));
        if (!callSid) return { claimed: false, invalid: true };
        await new Promise((resolve, reject) => {
            this.db.run(
                "DELETE FROM speko_reconciliation_leases WHERE lease_until <= CURRENT_TIMESTAMP",
                (err) => err ? reject(err) : resolve(),
            );
        });
        return new Promise((resolve, reject) => {
            this.db.run(
                `INSERT OR IGNORE INTO speko_reconciliation_leases (call_sid, lease_until)
                 VALUES (?, datetime('now', ?))`,
                [callSid, `+${leaseSeconds} seconds`],
                function(err) {
                    if (err) reject(err);
                    else resolve({ claimed: (this.changes || 0) > 0 });
                },
            );
        });
    }

    async releaseSpekoReconciliation(payload = {}) {
        const callSid = String(payload.call_sid || '').trim();
        if (!callSid) return 0;
        return new Promise((resolve, reject) => {
            this.db.run(
                'DELETE FROM speko_reconciliation_leases WHERE call_sid = ?',
                [callSid],
                function(err) {
                    if (err) reject(err);
                    else resolve(this.changes || 0);
                },
            );
        });
    }

    async claimSpekoCallSequence(payload = {}) {
        const callSid = String(payload.call_sid || '').trim();
        const sequence = Number(payload.sequence_number);
        const eventKey = String(payload.event_key || '').trim();
        const leaseSeconds = Math.max(10, Math.min(300, Number(payload.lease_seconds) || 60));
        if (!callSid || !eventKey || !Number.isSafeInteger(sequence) || sequence < 1) {
            return { claimed: false, stale: false, invalid: true };
        }
        const sql = `
            INSERT INTO speko_call_sequence_claims (
                call_sid, sequence_number, event_key, lease_until
            )
            SELECT ?, ?, ?, datetime('now', ?)
            WHERE ? > COALESCE((
                SELECT sequence_number FROM speko_call_sequences WHERE call_sid = ?
            ), 0)
            ON CONFLICT(call_sid) DO UPDATE SET
                sequence_number = excluded.sequence_number,
                event_key = excluded.event_key,
                lease_until = excluded.lease_until,
                created_at = CURRENT_TIMESTAMP
            WHERE speko_call_sequence_claims.lease_until <= CURRENT_TIMESTAMP
              AND excluded.sequence_number > COALESCE((
                  SELECT sequence_number FROM speko_call_sequences WHERE call_sid = excluded.call_sid
              ), 0)
        `;
        const changed = await new Promise((resolve, reject) => {
            this.db.run(
                sql,
                [callSid, sequence, eventKey, `+${leaseSeconds} seconds`, sequence, callSid],
                function(err) {
                    if (err) reject(err);
                    else resolve((this.changes || 0) > 0);
                }
            );
        });
        if (changed) return { claimed: true, stale: false };
        const lastSequence = await this.getSpekoCallSequence({ call_sid: callSid });
        return { claimed: false, stale: lastSequence >= sequence, busy: lastSequence < sequence };
    }

    async finishSpekoCallSequence(payload = {}) {
        const callSid = String(payload.call_sid || '').trim();
        const sequence = Number(payload.sequence_number);
        const eventKey = String(payload.event_key || '').trim();
        if (!callSid || !eventKey || !Number.isSafeInteger(sequence) || sequence < 1) {
            return { advanced: false };
        }
        const run = (sql, params = []) => new Promise((resolve, reject) => {
            this.db.run(sql, params, function(err) {
                if (err) reject(err);
                else resolve(this.changes || 0);
            });
        });
        const changed = await run(`
            INSERT INTO speko_call_sequences (call_sid, sequence_number, updated_at)
            SELECT call_sid, sequence_number, CURRENT_TIMESTAMP
            FROM speko_call_sequence_claims
            WHERE call_sid = ? AND sequence_number = ? AND event_key = ?
            ON CONFLICT(call_sid) DO UPDATE SET
                sequence_number = excluded.sequence_number,
                updated_at = CURRENT_TIMESTAMP
            WHERE excluded.sequence_number > speko_call_sequences.sequence_number
        `, [callSid, sequence, eventKey]);
        if (!changed) return { advanced: false };
        await run(
            'DELETE FROM speko_call_sequence_claims WHERE call_sid = ? AND sequence_number = ? AND event_key = ?',
            [callSid, sequence, eventKey],
        );
        return { advanced: true };
    }

    async releaseSpekoCallSequenceClaim(payload = {}) {
        const callSid = String(payload.call_sid || '').trim();
        const eventKey = String(payload.event_key || '').trim();
        const sequence = Number(payload.sequence_number);
        if (!callSid || !eventKey) return 0;
        return new Promise((resolve, reject) => {
            const sql = sequence
                ? 'DELETE FROM speko_call_sequence_claims WHERE call_sid = ? AND event_key = ? AND sequence_number = ?'
                : 'DELETE FROM speko_call_sequence_claims WHERE call_sid = ? AND event_key = ?';
            const params = sequence ? [callSid, eventKey, sequence] : [callSid, eventKey];
            this.db.run(sql, params, function(err) {
                if (err) reject(err);
                else resolve(this.changes || 0);
            });
        });
    }

    async isProviderEventIdempotencyActive(payload = {}) {
        const source = String(payload.source || '').trim();
        const payloadHash = String(payload.payload_hash || '').trim();
        const eventKey = String(payload.event_key || '').trim();
        if (!eventKey && (!source || !payloadHash)) {
            return { active: false };
        }

        return new Promise((resolve, reject) => {
            const cleanupSql = `
                DELETE FROM provider_event_idempotency
                WHERE expires_at <= CURRENT_TIMESTAMP
            `;
            const byEventKeySql = `
                SELECT event_key
                FROM provider_event_idempotency
                WHERE event_key = ?
                  AND expires_at > CURRENT_TIMESTAMP
                LIMIT 1
            `;
            const bySourceHashSql = `
                SELECT event_key
                FROM provider_event_idempotency
                WHERE source = ?
                  AND payload_hash = ?
                  AND expires_at > CURRENT_TIMESTAMP
                LIMIT 1
            `;

            this.db.run(cleanupSql, (cleanupErr) => {
                if (cleanupErr) {
                    reject(cleanupErr);
                    return;
                }

                const sql = eventKey ? byEventKeySql : bySourceHashSql;
                const params = eventKey ? [eventKey] : [source, payloadHash];
                this.db.get(sql, params, (err, row) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve({ active: Boolean(row) });
                    }
                });
            });
        });
    }

    async pruneProviderEventIdempotency() {
        return new Promise((resolve, reject) => {
            const sql = `
                DELETE FROM provider_event_idempotency
                WHERE expires_at <= CURRENT_TIMESTAMP
            `;
            this.db.run(sql, function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes || 0);
                }
            });
        });
    }

    async reserveOutboundCallIdempotency(payload = {}) {
        const idempotencyKey = String(payload.idempotency_key || '').trim();
        const provider = String(payload.provider || '').trim().toLowerCase();
        const requestHash = String(payload.request_hash || '').trim() || null;
        if (!idempotencyKey || !provider) {
            return { reserved: false };
        }
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT OR IGNORE INTO outbound_call_idempotency (
                    idempotency_key, provider, request_hash, status, updated_at
                )
                VALUES (?, ?, ?, 'pending', CURRENT_TIMESTAMP)
            `;
            this.db.run(sql, [idempotencyKey, provider, requestHash], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ reserved: (this.changes || 0) > 0 });
                }
            });
        });
    }

    async claimOutboundCallAttempt(payload = {}) {
        const idempotencyKey = String(payload.idempotency_key || '').trim();
        const leaseSeconds = Math.max(10, Math.min(300, Number(payload.lease_seconds) || 90));
        if (!idempotencyKey) return { claimed: false };
        return new Promise((resolve, reject) => {
            this.db.run(
                'DELETE FROM outbound_call_attempt_leases WHERE lease_until <= CURRENT_TIMESTAMP',
                (cleanupError) => {
                    if (cleanupError) return reject(cleanupError);
                    this.db.run(
                        `INSERT OR IGNORE INTO outbound_call_attempt_leases (idempotency_key, lease_until)
                         VALUES (?, datetime('now', ?))`,
                        [idempotencyKey, `+${leaseSeconds} seconds`],
                        function(err) {
                            if (err) reject(err);
                            else resolve({ claimed: (this.changes || 0) > 0 });
                        },
                    );
                },
            );
        });
    }

    async releaseOutboundCallAttempt(payload = {}) {
        const idempotencyKey = String(payload.idempotency_key || '').trim();
        if (!idempotencyKey) return 0;
        return new Promise((resolve, reject) => {
            this.db.run(
                'DELETE FROM outbound_call_attempt_leases WHERE idempotency_key = ?',
                [idempotencyKey],
                function(err) {
                    if (err) reject(err);
                    else resolve(this.changes || 0);
                },
            );
        });
    }

    async getOutboundCallIdempotency(idempotency_key) {
        const key = String(idempotency_key || '').trim();
        if (!key) return null;
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT *
                FROM outbound_call_idempotency
                WHERE idempotency_key = ?
                LIMIT 1
            `;
            this.db.get(sql, [key], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row || null);
                }
            });
        });
    }

    async markOutboundCallIdempotencyUncertain(payload = {}) {
        const idempotencyKey = String(payload.idempotency_key || '').trim();
        const provider = String(payload.provider || '').trim().toLowerCase();
        if (!idempotencyKey || !provider) return 0;
        const rawCode = String(payload.uncertainty_code || 'provider_outcome_unknown').trim();
        const uncertaintyCode = rawCode.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 100) || 'provider_outcome_unknown';
        return new Promise((resolve, reject) => {
            this.db.run(`
                UPDATE outbound_call_idempotency
                SET outcome_uncertain = 1,
                    uncertainty_code = ?,
                    uncertain_at = COALESCE(uncertain_at, CURRENT_TIMESTAMP),
                    updated_at = CURRENT_TIMESTAMP
                WHERE idempotency_key = ? AND provider = ? AND status = 'pending'
            `, [uncertaintyCode, idempotencyKey, provider], function(err) {
                if (err) reject(err);
                else resolve(this.changes || 0);
            });
        });
    }

    async completeOutboundCallIdempotency(payload = {}) {
        const idempotencyKey = String(payload.idempotency_key || '').trim();
        const provider = String(payload.provider || '').trim().toLowerCase();
        if (!idempotencyKey || !provider) return 0;
        const requestHash = String(payload.request_hash || '').trim() || null;
        const callSid = String(payload.call_sid || '').trim() || null;
        const status = ['pending', 'completed', 'failed'].includes(String(payload.status || '').toLowerCase())
            ? String(payload.status || '').toLowerCase()
            : 'failed';
        const responsePayload = payload.response_payload != null
            ? JSON.stringify(payload.response_payload)
            : null;
        const errorMessage = payload.error_message != null
            ? String(payload.error_message).trim() || null
            : null;

        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO outbound_call_idempotency (
                    idempotency_key, provider, request_hash, call_sid,
                    status, response_payload, error_message, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(idempotency_key) DO UPDATE SET
                    provider = excluded.provider,
                    request_hash = COALESCE(excluded.request_hash, outbound_call_idempotency.request_hash),
                    call_sid = COALESCE(excluded.call_sid, outbound_call_idempotency.call_sid),
                    status = excluded.status,
                    response_payload = excluded.response_payload,
                    error_message = excluded.error_message,
                    outcome_uncertain = 0,
                    uncertainty_code = NULL,
                    uncertain_at = NULL,
                    updated_at = CURRENT_TIMESTAMP
            `;
            this.db.run(
                sql,
                [
                    idempotencyKey,
                    provider,
                    requestHash,
                    callSid,
                    status,
                    responsePayload,
                    errorMessage,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes || 0);
                    }
                }
            );
        });
    }

    async reserveCallScriptMutationIdempotency(idempotencyKey, fingerprint) {
        const key = String(idempotencyKey || '').trim();
        const normalizedFingerprint = String(fingerprint || '').trim();
        if (!key || !normalizedFingerprint) {
            return { reserved: false, record: null };
        }
        const dbInstance = this;
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT OR IGNORE INTO call_script_mutation_idempotency (
                    idempotency_key, fingerprint, status, updated_at
                )
                VALUES (?, ?, 'pending', CURRENT_TIMESTAMP)
            `;
            this.db.run(sql, [key, normalizedFingerprint], function(err) {
                if (err) {
                    reject(err);
                    return;
                }
                const reserved = (this.changes || 0) > 0;
                dbInstance
                    .getCallScriptMutationIdempotency(key)
                    .then((record) => resolve({ reserved, record }))
                    .catch(reject);
            });
        });
    }

    async getCallScriptMutationIdempotency(idempotencyKey) {
        const key = String(idempotencyKey || '').trim();
        if (!key) return null;
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT *
                FROM call_script_mutation_idempotency
                WHERE idempotency_key = ?
                LIMIT 1
            `;
            this.db.get(sql, [key], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row || null);
                }
            });
        });
    }

    async completeCallScriptMutationIdempotency(idempotencyKey, fingerprint, statusCode, body) {
        const key = String(idempotencyKey || '').trim();
        const normalizedFingerprint = String(fingerprint || '').trim();
        if (!key || !normalizedFingerprint) return 0;
        const responseStatus = Number.isFinite(Number(statusCode))
            ? Math.max(100, Math.floor(Number(statusCode)))
            : 200;
        const responseBody = body !== undefined ? JSON.stringify(body) : null;
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO call_script_mutation_idempotency (
                    idempotency_key, fingerprint, status, response_status, response_body, updated_at
                )
                VALUES (?, ?, 'done', ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(idempotency_key) DO UPDATE SET
                    fingerprint = excluded.fingerprint,
                    status = 'done',
                    response_status = excluded.response_status,
                    response_body = excluded.response_body,
                    updated_at = CURRENT_TIMESTAMP
            `;
            this.db.run(sql, [key, normalizedFingerprint, responseStatus, responseBody], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes || 0);
                }
            });
        });
    }

    async clearCallScriptMutationIdempotency(idempotencyKey) {
        const key = String(idempotencyKey || '').trim();
        if (!key) return 0;
        return new Promise((resolve, reject) => {
            const sql = `
                DELETE FROM call_script_mutation_idempotency
                WHERE idempotency_key = ?
            `;
            this.db.run(sql, [key], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes || 0);
                }
            });
        });
    }

    async upsertVonageCallMapping(call_sid, vonage_uuid, source = null) {
        const callSid = String(call_sid || '').trim();
        const vonageUuid = String(vonage_uuid || '').trim();
        const mappingSource = String(source || '').trim() || null;
        if (!callSid || !vonageUuid) return 0;
        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO vonage_call_mappings (
                    vonage_uuid, call_sid, source, updated_at
                )
                VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(vonage_uuid) DO UPDATE SET
                    call_sid = excluded.call_sid,
                    source = COALESCE(excluded.source, vonage_call_mappings.source),
                    updated_at = CURRENT_TIMESTAMP
            `;
            this.db.run(sql, [vonageUuid, callSid, mappingSource], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes || 0);
                }
            });
        });
    }

    async getVonageCallSidByUuid(vonage_uuid) {
        const vonageUuid = String(vonage_uuid || '').trim();
        if (!vonageUuid) return null;
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT call_sid, vonage_uuid, source, created_at, updated_at
                FROM vonage_call_mappings
                WHERE vonage_uuid = ?
                LIMIT 1
            `;
            this.db.get(sql, [vonageUuid], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row || null);
                }
            });
        });
    }

    async listRecentVonageCallMappings(limit = 200) {
        const safeLimit = Number.isFinite(Number(limit))
            ? Math.max(1, Math.min(1000, Math.floor(Number(limit))))
            : 200;
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT vonage_uuid, call_sid, source, created_at, updated_at
                FROM vonage_call_mappings
                ORDER BY updated_at DESC
                LIMIT ?
            `;
            this.db.all(sql, [safeLimit], (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
    }

    async getCallRuntimeState(call_sid) {
        if (!call_sid) return null;
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT *
                FROM call_runtime_state
                WHERE call_sid = ?
                LIMIT 1
            `;
            this.db.get(sql, [call_sid], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row || null);
                }
            });
        });
    }

    async upsertCallRuntimeState(payload = {}) {
        const callSid = String(payload.call_sid || '').trim();
        if (!callSid) return 0;
        const interactionCount = Number(payload.interaction_count);
        const digitCaptureActive = payload.digit_capture_active ? 1 : 0;
        const snapshot = payload.snapshot != null
            ? JSON.stringify(payload.snapshot)
            : null;

        return new Promise((resolve, reject) => {
            const sql = `
                INSERT INTO call_runtime_state (
                    call_sid,
                    provider,
                    interaction_count,
                    flow_state,
                    call_mode,
                    digit_capture_active,
                    snapshot,
                    updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(call_sid) DO UPDATE SET
                    provider = COALESCE(excluded.provider, call_runtime_state.provider),
                    interaction_count = COALESCE(excluded.interaction_count, call_runtime_state.interaction_count),
                    flow_state = COALESCE(excluded.flow_state, call_runtime_state.flow_state),
                    call_mode = COALESCE(excluded.call_mode, call_runtime_state.call_mode),
                    digit_capture_active = excluded.digit_capture_active,
                    snapshot = COALESCE(excluded.snapshot, call_runtime_state.snapshot),
                    updated_at = CURRENT_TIMESTAMP
            `;
            this.db.run(
                sql,
                [
                    callSid,
                    payload.provider || null,
                    Number.isFinite(interactionCount)
                        ? Math.max(0, Math.floor(interactionCount))
                        : 0,
                    payload.flow_state || null,
                    payload.call_mode || null,
                    digitCaptureActive,
                    snapshot,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes || 0);
                    }
                }
            );
        });
    }

    async deleteCallRuntimeState(call_sid) {
        const callSid = String(call_sid || '').trim();
        if (!callSid) return 0;
        return new Promise((resolve, reject) => {
            this.db.run(
                'DELETE FROM call_runtime_state WHERE call_sid = ?',
                [callSid],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes || 0);
                    }
                }
            );
        });
    }

    async cleanupCallRuntimeState(hoursToKeep = 24) {
        const safeHours = Math.max(1, Number(hoursToKeep) || 24);
        return new Promise((resolve, reject) => {
            const sql = `
                DELETE FROM call_runtime_state
                WHERE updated_at < datetime('now', '-' || ? || ' hours')
            `;
            this.db.run(sql, [safeHours], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes || 0);
                }
            });
        });
    }

    async getLatestActiveCallForUserChatId(userChatId) {
        const normalizedUserChatId = String(userChatId || '').trim();
        if (!normalizedUserChatId) return null;
        const placeholders = CALL_ACTIVE_STATUSES.map(() => '?').join(', ');
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT
                    c.*,
                    crs.provider AS runtime_provider,
                    crs.interaction_count AS runtime_interaction_count,
                    crs.flow_state AS runtime_flow_state,
                    crs.call_mode AS runtime_call_mode,
                    crs.digit_capture_active AS runtime_digit_capture_active,
                    crs.snapshot AS runtime_snapshot,
                    crs.updated_at AS runtime_updated_at
                FROM calls c
                LEFT JOIN call_runtime_state crs ON crs.call_sid = c.call_sid
                WHERE TRIM(COALESCE(c.user_chat_id, '')) = ?
                  AND COALESCE(
                    NULLIF(REPLACE(LOWER(TRIM(c.status)), '_', '-'), ''),
                    NULLIF(REPLACE(LOWER(TRIM(c.twilio_status)), '_', '-'), '')
                  ) IN (${placeholders})
                ORDER BY datetime(COALESCE(crs.updated_at, c.updated_at, c.started_at, c.created_at)) DESC
                LIMIT 1
            `;
            this.db.get(sql, [normalizedUserChatId, ...CALL_ACTIVE_STATUSES], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row || null);
                }
            });
        });
    }

    // NEW: Get recent calls with transcripts count (REQUIRED FOR API ENDPOINTS)
    async getRecentCalls(limitOrOptions = 10, offset = 0) {
        let limit = 10;
        let actualOffset = 0;
        let status = null;
        let direction = null;
        let search = null;
        let start = null;
        let end = null;

        if (typeof limitOrOptions === 'object' && limitOrOptions !== null) {
            limit = Number(limitOrOptions.limit ?? 10);
            actualOffset = Number(limitOrOptions.offset ?? 0);
            status = limitOrOptions.status ?? null;
            direction = limitOrOptions.direction ?? null;
            search = limitOrOptions.query ?? null;
            start = limitOrOptions.start ?? null;
            end = limitOrOptions.end ?? null;
        } else {
            limit = Number(limitOrOptions ?? 10);
            actualOffset = Number(offset ?? 0);
        }

        const where = [];
        const params = [];

        if (status) {
            const statuses = String(status)
                .split(',')
                .map((value) => value.trim().toLowerCase())
                .filter(Boolean);
            if (statuses.length === 1) {
                where.push('LOWER(c.status) = ?');
                params.push(statuses[0]);
            } else if (statuses.length > 1) {
                where.push(`LOWER(c.status) IN (${statuses.map(() => '?').join(',')})`);
                params.push(...statuses);
            }
        }

        if (direction) {
            const directions = String(direction)
                .split(',')
                .map((value) => value.trim().toLowerCase())
                .filter(Boolean);
            if (directions.length === 1) {
                where.push('LOWER(c.direction) = ?');
                params.push(directions[0]);
            } else if (directions.length > 1) {
                where.push(`LOWER(c.direction) IN (${directions.map(() => '?').join(',')})`);
                params.push(...directions);
            }
        }

        if (search) {
            const needle = `%${String(search).trim()}%`;
            where.push('(c.phone_number LIKE ? OR c.call_sid LIKE ?)');
            params.push(needle, needle);
        }

        if (start) {
            where.push('c.created_at >= ?');
            params.push(start);
        }

        if (end) {
            where.push('c.created_at <= ?');
            params.push(end);
        }

        const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';

        return new Promise((resolve, reject) => {
            const query = `
                SELECT 
                    c.*,
                    COUNT(t.id) as transcript_count
                FROM calls c
                LEFT JOIN transcripts t ON c.call_sid = t.call_sid
                ${whereClause}
                GROUP BY c.call_sid
                ORDER BY c.created_at DESC
                LIMIT ? OFFSET ?
            `;

            params.push(limit, actualOffset);
            this.db.all(query, params, (err, rows) => {
                if (err) {
                    console.error('Database error in getRecentCalls:', err);
                    reject(err);
                } else {
                    this.attachLatestCallDispositions(rows || [])
                        .then(resolve)
                        .catch(reject);
                }
            });
        });
    }

    // NEW: Get total calls count (REQUIRED FOR API ENDPOINTS)
    async getCallsCount() {
        return new Promise((resolve, reject) => {
            this.db.get('SELECT COUNT(*) as count FROM calls', (err, row) => {
                if (err) {
                    console.error('Database error in getCallsCount:', err);
                    reject(err);
                } else {
                    resolve(row?.count || 0);
                }
            });
        });
    }

    async getRecentCallCountByNumber(number, hours = 24) {
        if (!number) return 0;
        const window = Math.max(1, Number(hours) || 24);
        const sql = `
            SELECT COUNT(*) as count
            FROM calls
            WHERE phone_number = ?
              AND created_at >= datetime('now', '-${window} hours')
        `;
        return new Promise((resolve, reject) => {
            this.db.get(sql, [number], (err, row) => {
                if (err) {
                    console.error('Database error in getRecentCallCountByNumber:', err);
                    reject(err);
                } else {
                    resolve(row?.count || 0);
                }
            });
        });
    }

    async getSetting(key) {
        return new Promise((resolve, reject) => {
            this.db.get('SELECT value FROM app_settings WHERE key = ?', [key], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row?.value ?? null);
                }
            });
        });
    }

    async setSetting(key, value) {
        return new Promise((resolve, reject) => {
            const stmt = this.db.prepare(`
                INSERT OR REPLACE INTO app_settings (key, value, updated_at)
                VALUES (?, ?, datetime('now'))
            `);
            stmt.run([key, value], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes);
                }
            });
            stmt.finalize();
        });
    }

    async getOperatorPreferences(actorKey) {
        const key = String(actorKey || "shared").trim().slice(0, 128) || "shared";
        return new Promise((resolve, reject) => {
            this.db.get(
                `SELECT actor_key, layout, transcript_turns, notification_level, language, updated_at
                 FROM operator_preferences WHERE actor_key = ? LIMIT 1`,
                [key],
                (error, row) => {
                    if (error) return reject(error);
                    resolve(row ? {
                        layout: row.layout,
                        transcript_turns: Number(row.transcript_turns) || 0,
                        notification_level: row.notification_level,
                        language: row.language,
                    } : null);
                },
            );
        });
    }

    async setOperatorPreferences(actorKey, preferences = {}) {
        const key = String(actorKey || "shared").trim().slice(0, 128) || "shared";
        const layout = preferences.layout === "expanded" ? "expanded" : "compact";
        const transcriptTurns = Number.isInteger(preferences.transcript_turns)
            ? Math.max(0, Math.min(5, preferences.transcript_turns))
            : 3;
        const notificationLevel = ["quiet", "normal", "urgent"].includes(preferences.notification_level)
            ? preferences.notification_level
            : "normal";
        const language = typeof preferences.language === "string" && preferences.language.trim()
            ? preferences.language.trim().slice(0, 32)
            : "en";
        return new Promise((resolve, reject) => {
            this.db.run(
                `INSERT INTO operator_preferences
                 (actor_key, layout, transcript_turns, notification_level, language, updated_at)
                 VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                 ON CONFLICT(actor_key) DO UPDATE SET
                   layout = excluded.layout,
                   transcript_turns = excluded.transcript_turns,
                   notification_level = excluded.notification_level,
                   language = excluded.language,
                   updated_at = CURRENT_TIMESTAMP`,
                [key, layout, transcriptTurns, notificationLevel, language],
                (error) => error ? reject(error) : resolve({
                    layout,
                    transcript_turns: transcriptTurns,
                    notification_level: notificationLevel,
                    language,
                }),
            );
        });
    }

    async tableExists(tableName) {
        return new Promise((resolve, reject) => {
            this.db.get(
                `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
                [tableName],
                (err, row) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(Boolean(row?.name));
                    }
                }
            );
        });
    }

    async indexExists(indexName) {
        return new Promise((resolve, reject) => {
            this.db.get(
                `SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?`,
                [indexName],
                (err, row) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(Boolean(row?.name));
                    }
                }
            );
        });
    }

    async ensureSchemaGuardrails(options = {}) {
        const expectedVersion = Math.max(1, Number(options.expectedVersion) || 1);
        const strict = options.strict !== false;
        const requiredTables = Array.isArray(options.requiredTables) ? options.requiredTables : [];
        const requiredIndexes = Array.isArray(options.requiredIndexes) ? options.requiredIndexes : [];
        const rawVersion = await this.getSetting('schema_version');
        let currentVersion = Number.parseInt(rawVersion, 10);
        if (!Number.isFinite(currentVersion)) {
            currentVersion = 0;
        }

        if (currentVersion > expectedVersion) {
            const error = new Error(`Database schema version ${currentVersion} is newer than supported ${expectedVersion}`);
            if (strict) throw error;
            console.warn(error.message);
        } else if (currentVersion < expectedVersion) {
            await this.setSetting('schema_version', String(expectedVersion));
            currentVersion = expectedVersion;
        }

        const missingTables = [];
        for (const tableName of requiredTables) {
            if (!tableName) continue;
            const exists = await this.tableExists(tableName);
            if (!exists) missingTables.push(tableName);
        }

        const missingIndexes = [];
        for (const indexName of requiredIndexes) {
            if (!indexName) continue;
            const exists = await this.indexExists(indexName);
            if (!exists) missingIndexes.push(indexName);
        }

        if (missingTables.length || missingIndexes.length) {
            const error = new Error(
                `Database schema artifacts missing. tables=${missingTables.join(',') || 'none'} indexes=${missingIndexes.join(',') || 'none'}`
            );
            if (strict) throw error;
            console.warn(error.message);
        }

        return {
            schema_version: currentVersion,
            expected_version: expectedVersion,
            strict,
            missing_tables: missingTables,
            missing_indexes: missingIndexes,
            ok: missingTables.length === 0 && missingIndexes.length === 0
        };
    }

    // Enhanced webhook notification creation with priority
    async createEnhancedWebhookNotification(call_sid, notification_type, telegram_chat_id, priority = 'normal', options = {}) {
        const dedupeKey = String(options?.dedupeKey || '').trim().slice(0, 256) || null;
        const result = await new Promise((resolve, reject) => {
            this.db.run(
                `INSERT INTO webhook_notifications (
                    call_sid, notification_type, telegram_chat_id, priority, retry_count, dedupe_key
                ) VALUES (?, ?, ?, ?, 0, ?)
                ON CONFLICT DO NOTHING`,
                [call_sid, notification_type, telegram_chat_id, priority, dedupeKey],
                function(err) {
                    if (err) reject(err);
                    else resolve({
                        id: this.changes ? this.lastID || null : null,
                        changes: this.changes || 0,
                    });
                },
            );
        });
        if (result.id) return result.id;
        if (dedupeKey) {
            const existing = await new Promise((resolve, reject) => {
                this.db.get(
                    'SELECT id FROM webhook_notifications WHERE dedupe_key = ? LIMIT 1',
                    [dedupeKey],
                    (err, row) => err ? reject(err) : resolve(row || null),
                );
            });
            if (existing?.id) return existing.id;
        }
        throw new Error('Webhook notification was not inserted');
    }

    // Backward compatibility method
    async createWebhookNotification(call_sid, notification_type, telegram_chat_id) {
        return this.createEnhancedWebhookNotification(call_sid, notification_type, telegram_chat_id, 'normal');
    }

    // Enhanced webhook notification update with delivery metrics
    async updateEnhancedWebhookNotification(id, status, error_message = null, telegram_message_id = null, options = {}) {
        const lockToken = options.lockToken ? String(options.lockToken) : null;
        return new Promise((resolve, reject) => {
            const sent_at = status === 'sent' ? new Date().toISOString() : null;
            const last_attempt_at = options.lastAttemptAt || new Date().toISOString();
            const next_attempt_at = options.nextAttemptAt || null;
            this.db.run(
                `UPDATE webhook_notifications
                 SET status = ?, error_message = ?, sent_at = ?,
                     telegram_message_id = COALESCE(?, telegram_message_id),
                     delivery_time_ms = CASE
                         WHEN ? = 'sent' THEN MAX(0, CAST((julianday(?) - julianday(created_at)) * 86400000 AS INTEGER))
                         ELSE delivery_time_ms
                     END,
                     retry_count = CASE WHEN ? = 'sent' THEN retry_count ELSE retry_count + 1 END,
                     last_attempt_at = ?, next_attempt_at = ?,
                     lock_token = NULL, locked_at = NULL, locked_until = NULL
                 WHERE id = ? AND (? IS NULL OR lock_token = ?)`,
                [
                    status,
                    error_message,
                    sent_at,
                    telegram_message_id,
                    status,
                    sent_at,
                    status,
                    last_attempt_at,
                    next_attempt_at,
                    id,
                    lockToken,
                    lockToken,
                ],
                function(err) {
                    if (err) reject(err);
                    else resolve(this.changes || 0);
                },
            );
        });
    }

    async getLiveConsoleIdentity(callSid) {
        const normalizedCallSid = String(callSid || '').trim();
        if (!normalizedCallSid) return null;
        return new Promise((resolve, reject) => {
            this.db.get(
                `SELECT telegram_chat_id, telegram_message_id
                 FROM webhook_notifications
                 WHERE call_sid = ? AND telegram_message_id IS NOT NULL
                 ORDER BY COALESCE(sent_at, created_at) DESC, id DESC
                 LIMIT 1`,
                [normalizedCallSid],
                (error, row) => {
                    if (error) return reject(error);
                    const chatId = String(row?.telegram_chat_id || '').trim();
                    const messageId = Number(row?.telegram_message_id);
                    resolve(
                        chatId && Number.isSafeInteger(messageId) && messageId > 0
                            ? { chatId, messageId }
                            : null
                    );
                },
            );
        });
    }

    async releaseEnhancedWebhookNotificationClaim(id, lockToken, nextAttemptAt) {
        if (!lockToken) return 0;
        return new Promise((resolve, reject) => {
            this.db.run(
                `UPDATE webhook_notifications
                 SET status = 'pending', next_attempt_at = ?, error_message = NULL,
                     lock_token = NULL, locked_at = NULL, locked_until = NULL
                 WHERE id = ? AND status = 'retrying' AND lock_token = ?`,
                [nextAttemptAt || null, id, String(lockToken)],
                function(err) {
                    if (err) reject(err);
                    else resolve(this.changes || 0);
                },
            );
        });
    }

    async claimEnhancedPendingWebhookNotifications(limit = 50, maxRetries = 3, leaseMs = 30000) {
        const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
        const safeRetries = Math.max(1, Math.min(20, Math.floor(Number(maxRetries) || 3)));
        const safeLeaseMs = Math.max(10000, Math.min(300000, Math.floor(Number(leaseMs) || 30000)));
        const now = new Date().toISOString();
        const lockedUntil = new Date(Date.now() + safeLeaseMs).toISOString();
        const usesDedicatedConnection = this.dbPath !== ':memory:';
        const connection = usesDedicatedConnection
            ? await new Promise((resolve, reject) => {
                const handle = new sqlite3.Database(this.dbPath, (err) => {
                    if (err) reject(err);
                    else resolve(handle);
                });
            })
            : this.db;
        const run = (sql, params = []) => new Promise((resolve, reject) => {
            connection.run(sql, params, function(err) {
                if (err) reject(err);
                else resolve(this.changes || 0);
            });
        });
        const all = (sql, params = []) => new Promise((resolve, reject) => {
            connection.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || []));
        });
        let transactionStarted = false;
        try {
            await run('PRAGMA busy_timeout = 5000');
            await run('BEGIN IMMEDIATE');
            transactionStarted = true;
            const expired = await run(
                `UPDATE webhook_notifications
                 SET status = 'failed',
                     error_message = 'telegram_delivery_outcome_unknown_requires_review',
                     next_attempt_at = NULL, lock_token = NULL, locked_at = NULL, locked_until = NULL
                 WHERE status = 'retrying'
                   AND lock_token IS NOT NULL
                   AND julianday(locked_until) <= julianday('now')`,
            );
            const candidates = await all(
                `SELECT wn.*,
                        c.phone_number, c.call_summary, c.ai_analysis,
                        c.status AS call_status, c.duration AS call_duration,
                        c.twilio_status
                 FROM webhook_notifications wn
                 JOIN calls c ON wn.call_sid = c.call_sid
                 WHERE wn.status IN ('pending', 'retrying')
                   AND wn.retry_count < ?
                   AND (wn.next_attempt_at IS NULL OR julianday(wn.next_attempt_at) <= julianday('now'))
                   AND (wn.lock_token IS NULL OR julianday(wn.locked_until) <= julianday('now'))
                 ORDER BY
                   CASE wn.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2
                     WHEN 'normal' THEN 3 WHEN 'low' THEN 4 ELSE 5 END,
                   CASE wn.notification_type WHEN 'call_failed' THEN 1
                     WHEN 'call_completed' THEN 2 WHEN 'call_transcript' THEN 3 ELSE 4 END,
                   wn.created_at ASC
                 LIMIT ?`,
                [safeRetries, safeLimit],
            );
            const claimed = [];
            for (const candidate of candidates) {
                const lockToken = randomUUID();
                const changed = await run(
                    `UPDATE webhook_notifications
                     SET status = 'retrying', lock_token = ?, locked_at = ?, locked_until = ?
                     WHERE id = ? AND status IN ('pending', 'retrying')
                       AND (lock_token IS NULL OR julianday(locked_until) <= julianday('now'))`,
                    [lockToken, now, lockedUntil, candidate.id],
                );
                if (changed) claimed.push({ ...candidate, status: 'retrying', lock_token: lockToken });
            }
            await run('COMMIT');
            transactionStarted = false;
            return { notifications: claimed, expired };
        } catch (error) {
            if (transactionStarted) await run('ROLLBACK').catch(() => {});
            throw error;
        } finally {
            if (usesDedicatedConnection) {
                await new Promise((resolve) => connection.close(() => resolve()));
            }
        }
    }

    async getWebhookNotificationStatusSummary() {
        const row = await new Promise((resolve, reject) => {
            this.db.get(
                `SELECT
                   (SELECT COUNT(*) FROM webhook_notifications WHERE status = 'pending') AS pending,
                   (SELECT COUNT(*) FROM webhook_notifications WHERE status = 'retrying') AS retrying,
                   (SELECT COUNT(*) FROM webhook_notifications
                    WHERE status = 'failed' AND created_at >= datetime('now', '-7 days')) AS failed,
                   (SELECT COUNT(*) FROM webhook_notifications
                    WHERE error_message = 'telegram_delivery_outcome_unknown_requires_review') AS delivery_unknown`,
                (err, result) => err ? reject(err) : resolve(result || {}),
            );
        });
        return {
            pending: Number(row.pending) || 0,
            retrying: Number(row.retrying) || 0,
            failed: Number(row.failed) || 0,
            delivery_unknown: Number(row.delivery_unknown) || 0,
        };
    }

    // Backward compatibility method
    async updateWebhookNotification(id, status, error_message = null) {
        return this.updateEnhancedWebhookNotification(id, status, error_message, null);
    }

    // Enhanced pending notifications with priority and retry logic
    async getEnhancedPendingWebhookNotifications(limit = 50, maxRetries = 3) {
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT 
                    wn.*,
                    c.phone_number, 
                    c.call_summary, 
                    c.ai_analysis,
                    c.status as call_status,
                    c.duration as call_duration,
                    c.twilio_status
                FROM webhook_notifications wn
                JOIN calls c ON wn.call_sid = c.call_sid
                WHERE wn.status IN ('pending', 'retrying')
                    AND wn.retry_count < ?
                    AND (wn.next_attempt_at IS NULL OR wn.next_attempt_at <= datetime('now'))
                ORDER BY 
                    CASE wn.priority
                        WHEN 'urgent' THEN 1
                        WHEN 'high' THEN 2
                        WHEN 'normal' THEN 3
                        WHEN 'low' THEN 4
                        ELSE 5
                    END,
                    CASE wn.notification_type
                        WHEN 'call_failed' THEN 1
                        WHEN 'call_completed' THEN 2
                        WHEN 'call_transcript' THEN 3
                        ELSE 4
                    END,
                    wn.created_at ASC
                LIMIT ?
            `;
            
            this.db.all(sql, [maxRetries, limit], (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
    }

    // Backward compatibility method
    async getPendingWebhookNotifications() {
        return this.getEnhancedPendingWebhookNotifications(50);
    }

    // FIXED: Enhanced notification metrics logging - Using INSERT OR REPLACE instead of ON CONFLICT
    async logNotificationMetric(notification_type, success, delivery_time_ms = null) {
        const today = new Date().toISOString().split('T')[0];
        
        return new Promise((resolve, reject) => {
            // First try to get existing record
            this.db.get(
                'SELECT * FROM notification_metrics WHERE date = ? AND notification_type = ?',
                [today, notification_type],
                (err, existingRow) => {
                    if (err) {
                        reject(err);
                        return;
                    }

                    const success_increment = success ? 1 : 0;
                    const failure_increment = success ? 0 : 1;
                    const delivery_time = delivery_time_ms || 0;

                    if (existingRow) {
                        // Update existing record
                        const new_total = existingRow.total_count + 1;
                        const new_success = existingRow.success_count + success_increment;
                        const new_failure = existingRow.failure_count + failure_increment;
                        const new_avg_delivery = ((existingRow.avg_delivery_time_ms * existingRow.total_count) + delivery_time) / new_total;

                        const stmt = this.db.prepare(`
                            UPDATE notification_metrics 
                            SET total_count = ?, success_count = ?, failure_count = ?, 
                                avg_delivery_time_ms = ?, updated_at = datetime('now')
                            WHERE id = ?
                        `);
                        
                        stmt.run([new_total, new_success, new_failure, new_avg_delivery, existingRow.id], function(err) {
                            if (err) {
                                reject(err);
                            } else {
                                resolve(this.changes);
                            }
                        });
                        stmt.finalize();
                    } else {
                        // Insert new record
                        const stmt = this.db.prepare(`
                            INSERT INTO notification_metrics 
                            (date, notification_type, total_count, success_count, failure_count, avg_delivery_time_ms)
                            VALUES (?, ?, 1, ?, ?, ?)
                        `);
                        
                        stmt.run([today, notification_type, success_increment, failure_increment, delivery_time], function(err) {
                            if (err) {
                                reject(err);
                            } else {
                                resolve(this.lastID);
                            }
                        });
                        stmt.finalize();
                    }
                }
            );
        });
    }

    // Enhanced service health logging
    async logServiceHealth(service_name, status, details = null) {
        return new Promise((resolve, reject) => {
            const stmt = this.db.prepare(`
                INSERT INTO service_health_logs (service_name, status, details)
                VALUES (?, ?, ?)
            `);
            
            stmt.run([service_name, status, JSON.stringify(details)], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.lastID);
                }
            });
            stmt.finalize();
        });
    }

    async getWebhookAckMetricsSummary(hours = 24) {
        const periodHours = Number.isFinite(Number(hours))
            ? Math.min(720, Math.max(1, Math.floor(Number(hours))))
            : 24;
        const sampleLimit = 10000;
        const routes = ['/webhook/call-status', '/webhook/speko'];
        const rows = await new Promise((resolve, reject) => {
            this.db.all(`
                SELECT details FROM service_health_logs
                WHERE service_name = 'webhook_ack'
                  AND status = 'response_completed'
                  AND timestamp >= datetime('now', ?)
                ORDER BY timestamp DESC, id DESC
                LIMIT ?
            `, [`-${periodHours} hours`, sampleLimit], (error, result) => {
                if (error) reject(error);
                else resolve(Array.isArray(result) ? result : []);
            });
        });
        const grouped = new Map(routes.map((route) => [route, []]));
        for (const row of rows) {
            let details;
            try { details = JSON.parse(row.details || '{}'); } catch (_) { continue; }
            if (!grouped.has(details.route) || details.operation !== 'response_completed') continue;
            const durationMs = Number(details.duration_ms);
            const statusCode = Number(details.http_status);
            if (!Number.isFinite(durationMs) || durationMs < 0 ||
                !Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) continue;
            grouped.get(details.route).push({ durationMs, statusCode });
        }
        const routeSummaries = routes.map((route) => {
            const samples = grouped.get(route);
            const sortedDurations = samples.map((sample) => sample.durationMs).sort((a, b) => a - b);
            const statusCounts = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
            let authenticationFailures = 0;
            for (const sample of samples) {
                const statusClass = `${Math.floor(sample.statusCode / 100)}xx`;
                if (Object.hasOwn(statusCounts, statusClass)) statusCounts[statusClass] += 1;
                if ([401, 403].includes(sample.statusCode)) authenticationFailures += 1;
            }
            const p95Index = sortedDurations.length
                ? Math.ceil(sortedDurations.length * 0.95) - 1
                : null;
            const p95Ms = p95Index === null ? null : sortedDurations[p95Index];
            return {
                route,
                completed_response_count: samples.length,
                status_counts: statusCounts,
                authentication_failure_count: authenticationFailures,
                p95_ms: p95Ms,
                target_ms: 2000,
                target_met: p95Ms !== null && p95Ms < 2000,
            };
        });
        return {
            period_hours: periodHours,
            denominator: 'persisted completed HTTP responses for the fixed webhook routes',
            sample_limit: sampleLimit,
            sample_window_truncated: rows.length === sampleLimit,
            routes: routeSummaries,
        };
    }

    // Call metrics tracking
    async addCallMetric(call_sid, metric_type, metric_value, metric_data = null) {
        return new Promise((resolve, reject) => {
            const stmt = this.db.prepare(`
                INSERT INTO call_metrics (call_sid, metric_type, metric_value, metric_data)
                VALUES (?, ?, ?, ?)
            `);
            
            stmt.run([call_sid, metric_type, metric_value, JSON.stringify(metric_data)], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.lastID);
                }
            });
            stmt.finalize();
        });
    }

    async addCallMetricOnce(call_sid, metric_type, metric_value, metric_data = null) {
        return new Promise((resolve, reject) => {
            const stmt = this.db.prepare(`
                INSERT INTO call_metrics (call_sid, metric_type, metric_value, metric_data)
                SELECT ?, ?, ?, ?
                WHERE NOT EXISTS (
                    SELECT 1 FROM call_metrics WHERE call_sid = ? AND metric_type = ?
                )
            `);
            stmt.run(
                [
                    call_sid,
                    metric_type,
                    metric_value,
                    JSON.stringify(metric_data),
                    call_sid,
                    metric_type,
                ],
                function (err) {
                    if (err) reject(err);
                    else resolve({ inserted: this.changes > 0, id: this.lastID || null });
                },
            );
            stmt.finalize();
        });
    }

    async getSpekoOperationalMetrics(hours = 24) {
        const periodHours = Number.isFinite(Number(hours))
            ? Math.min(720, Math.max(1, Math.floor(Number(hours))))
            : 24;
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT
                    CASE
                        WHEN metric_type = 'speko_webhook_event'
                        THEN COALESCE(json_extract(metric_data, '$.event_type'), 'unknown') ||
                             CASE
                                 WHEN json_extract(metric_data, '$.status') IS NOT NULL
                                 THEN ':' || json_extract(metric_data, '$.status')
                                 ELSE ''
                             END
                        WHEN metric_type = 'speko_call_created'
                             AND json_extract(metric_data, '$.event_type') IS NOT NULL
                        THEN json_extract(metric_data, '$.event_type')
                        ELSE metric_type
                    END AS event,
                    COUNT(*) AS count,
                    SUM(metric_value) AS total,
                    AVG(metric_value) AS average,
                    MAX(timestamp) AS last_occurrence
                FROM call_metrics
                WHERE metric_type GLOB 'speko_*'
                  AND timestamp >= datetime('now', ?)
                GROUP BY event
                ORDER BY event
            `;
            this.db.all(sql, [`-${periodHours} hours`], (err, rows) => {
                if (err) return reject(err);
                resolve({
                    period_hours: periodHours,
                    events: rows.map((row) => ({
                        event: row.event,
                        count: Number(row.count) || 0,
                        total: Number(row.total) || 0,
                        average: Number(row.average) || 0,
                        last_occurrence: row.last_occurrence || null,
                    })),
                });
            });
        });
    }

    async getCallQualityMetricsSummary(hours = 24) {
        const periodHours = Number.isFinite(Number(hours))
            ? Math.min(720, Math.max(1, Math.floor(Number(hours))))
            : 24;
        const sampleLimit = 10000;
        return new Promise((resolve, reject) => {
            this.db.get(`
                SELECT
                    COUNT(*) AS total_samples,
                    COALESCE((
                        SELECT COUNT(*) FROM call_metrics
                        WHERE metric_type = 'first_assistant_audio_missing'
                          AND timestamp >= datetime('now', ?)
                    ), 0) AS missing_audio_calls,
                    COALESCE((
                        SELECT COUNT(*) FROM call_metrics
                        WHERE metric_type = 'voice_response_latency_ms'
                          AND timestamp >= datetime('now', ?)
                    ), 0) AS response_total_samples,
                    COALESCE((
                        SELECT COUNT(*) FROM call_metrics
                        WHERE metric_type = 'voice_response_audio_missing'
                          AND timestamp >= datetime('now', ?)
                    ), 0) AS missing_response_turns,
                    COALESCE((
                        SELECT SUM(metric_value) FROM call_metrics
                        WHERE metric_type = 'transcript_persistence_failure'
                          AND timestamp >= datetime('now', ?)
                    ), 0) AS transcript_persistence_failures,
                    COALESCE((
                        SELECT SUM(metric_value) FROM call_metrics
                        WHERE metric_type IN ('voice_tts_generation', 'voice_tts_failure')
                          AND timestamp >= datetime('now', ?)
                    ), 0) AS tts_attempts,
                    COALESCE((
                        SELECT COUNT(*) FROM call_metrics
                        WHERE metric_type = 'asr_confidence'
                          AND timestamp >= datetime('now', ?)
                    ), 0) AS asr_confidence_samples,
                    COALESCE((
                        SELECT SUM(metric_value) FROM call_metrics
                        WHERE metric_type = 'asr_confidence_missing'
                          AND timestamp >= datetime('now', ?)
                    ), 0) AS asr_confidence_missing,
                    (
                        SELECT AVG(metric_value) FROM call_metrics
                        WHERE metric_type = 'asr_confidence'
                          AND timestamp >= datetime('now', ?)
                    ) AS asr_confidence_average,
                    COALESCE((
                        SELECT json_group_array(json_object(
                            'provider', provider,
                            'stt_provider', stt_provider,
                            'samples', samples,
                            'average', average
                        ))
                        FROM (
                            SELECT
                                CASE WHEN json_extract(metric_data, '$.provider') IN ('twilio', 'plivo', 'vonage', 'speko')
                                    THEN json_extract(metric_data, '$.provider') ELSE 'unknown' END AS provider,
                                CASE WHEN json_extract(metric_data, '$.stt_provider') = 'deepgram'
                                    THEN 'deepgram' ELSE 'unknown' END AS stt_provider,
                                COUNT(*) AS samples,
                                ROUND(AVG(metric_value), 3) AS average
                            FROM call_metrics
                            WHERE metric_type = 'asr_confidence'
                              AND timestamp >= datetime('now', ?)
                            GROUP BY provider, stt_provider
                            ORDER BY provider, stt_provider
                        )
                    ), '[]') AS asr_confidence_by_provider,
                    COALESCE((
                        SELECT SUM(metric_value) FROM call_metrics
                        WHERE (
                            metric_type = 'voice_tts_failure'
                            OR (metric_type = 'voice_tts_generation'
                                AND json_extract(metric_data, '$.success') = 0)
                        )
                          AND timestamp >= datetime('now', ?)
                    ), 0) AS tts_failures,
                    COALESCE((
                        SELECT json_group_array(json_object(
                            'provider', provider,
                            'attempts', attempts,
                            'failures', failures
                        ))
                        FROM (
                            SELECT
                                CASE
                                    WHEN json_extract(metric_data, '$.provider') IN ('twilio', 'plivo', 'vonage', 'speko')
                                    THEN json_extract(metric_data, '$.provider')
                                    ELSE 'unknown'
                                END AS provider,
                                SUM(metric_value) AS attempts,
                                SUM(CASE
                                    WHEN metric_type = 'voice_tts_failure'
                                      OR json_extract(metric_data, '$.success') = 0
                                    THEN metric_value ELSE 0
                                END) AS failures
                            FROM call_metrics
                            WHERE metric_type IN ('voice_tts_generation', 'voice_tts_failure')
                              AND timestamp >= datetime('now', ?)
                            GROUP BY CASE
                                WHEN json_extract(metric_data, '$.provider') IN ('twilio', 'plivo', 'vonage', 'speko')
                                THEN json_extract(metric_data, '$.provider')
                                ELSE 'unknown'
                            END
                            ORDER BY provider
                        )
                    ), '[]') AS tts_by_provider
                    , COALESCE((
                        SELECT COUNT(*) FROM call_metrics
                        WHERE metric_type = 'tool_execution_latency_ms'
                          AND timestamp >= datetime('now', '-${periodHours} hours')
                    ), 0) AS tool_latency_samples
                    , (
                        SELECT AVG(metric_value) FROM call_metrics
                        WHERE metric_type = 'tool_execution_latency_ms'
                          AND timestamp >= datetime('now', '-${periodHours} hours')
                    ) AS tool_latency_average
                    , COALESCE((
                        SELECT json_group_array(json_object(
                            'provider', provider,
                            'tool', tool,
                            'outcome', outcome,
                            'samples', samples,
                            'average_ms', average_ms,
                            'max_ms', max_ms
                        ))
                        FROM (
                            SELECT
                                CASE WHEN json_extract(metric_data, '$.provider') IN ('twilio', 'plivo', 'vonage', 'speko')
                                    THEN json_extract(metric_data, '$.provider') ELSE 'unknown' END AS provider,
                                CASE WHEN json_extract(metric_data, '$.tool') GLOB '[A-Za-z]*'
                                       AND length(json_extract(metric_data, '$.tool')) BETWEEN 1 AND 64
                                    THEN json_extract(metric_data, '$.tool') ELSE 'unknown' END AS tool,
                                CASE WHEN json_extract(metric_data, '$.outcome') IN ('success', 'failure')
                                    THEN json_extract(metric_data, '$.outcome') ELSE 'unknown' END AS outcome,
                                COUNT(*) AS samples,
                                ROUND(AVG(metric_value), 1) AS average_ms,
                                MAX(metric_value) AS max_ms
                            FROM call_metrics
                            WHERE metric_type = 'tool_execution_latency_ms'
                              AND timestamp >= datetime('now', '-${periodHours} hours')
                            GROUP BY provider, tool, outcome
                            ORDER BY provider, tool, outcome
                        )
                    ), '[]') AS tool_latency_by_dimension
                FROM call_metrics
                WHERE metric_type = 'first_assistant_audio_ms'
                  AND timestamp >= datetime('now', ?)
            `, [
                `-${periodHours} hours`,
                `-${periodHours} hours`,
                `-${periodHours} hours`,
                `-${periodHours} hours`,
                `-${periodHours} hours`,
                `-${periodHours} hours`,
                `-${periodHours} hours`,
                `-${periodHours} hours`,
                `-${periodHours} hours`,
                `-${periodHours} hours`,
                `-${periodHours} hours`,
                `-${periodHours} hours`,
            ], (summaryErr, summary) => {
                if (summaryErr) return reject(summaryErr);
                this.db.all(`
                    SELECT metric_type, metric_value, metric_data FROM (
                        SELECT metric_type, metric_value, metric_data, timestamp
                        FROM call_metrics
                        WHERE metric_type = 'first_assistant_audio_ms'
                          AND timestamp >= datetime('now', ?)
                        ORDER BY timestamp DESC
                        LIMIT ?
                    )
                    UNION ALL
                    SELECT metric_type, metric_value, metric_data FROM (
                        SELECT metric_type, metric_value, metric_data, timestamp
                        FROM call_metrics
                        WHERE metric_type = 'voice_response_latency_ms'
                          AND timestamp >= datetime('now', ?)
                        ORDER BY timestamp DESC
                        LIMIT ?
                    )
                `, [`-${periodHours} hours`, sampleLimit, `-${periodHours} hours`, sampleLimit], (err, rows) => {
                    if (err) return reject(err);
                    const firstAudioRows = (Array.isArray(rows) ? rows : [])
                        .filter((row) => row.metric_type === 'first_assistant_audio_ms');
                    const responseRows = (Array.isArray(rows) ? rows : [])
                        .filter((row) => row.metric_type === 'voice_response_latency_ms');
                    const firstAudioMs = [];
                    const responseLatencyMs = [];
                    const firstAudioDimensions = new Map();
                    const responseDimensions = new Map();
                    const addDimension = (dimensions, data, value, includeThreshold) => {
                        const provider = String(data.provider || 'unknown').slice(0, 32);
                        const direction = data.direction === 'inbound' ? 'inbound' : 'outbound';
                        const runtime = String(data.runtime || 'unknown').slice(0, 32);
                        const rawThreshold = includeThreshold ? Number(data.threshold_ms) : NaN;
                        const threshold = Number.isFinite(rawThreshold) && rawThreshold > 0 ? rawThreshold : null;
                        const key = `${provider}|${direction}|${runtime}|${threshold ?? 'none'}`;
                        const aggregate = dimensions.get(key) || {
                            provider,
                            direction,
                            runtime,
                            count: 0,
                            total_ms: 0,
                            max_ms: 0,
                            ...(includeThreshold ? { slo_threshold_ms: threshold, slo_breaches: 0 } : {}),
                        };
                        aggregate.count += 1;
                        aggregate.total_ms += value;
                        aggregate.max_ms = Math.max(aggregate.max_ms, value);
                        if (includeThreshold && threshold !== null && value > threshold) aggregate.slo_breaches += 1;
                        dimensions.set(key, aggregate);
                    };
                    const parseData = (raw) => {
                        try {
                            return raw ? JSON.parse(raw) : {};
                        } catch (_) {
                            return {};
                        }
                    };
                    for (const row of firstAudioRows) {
                        const value = Number(row.metric_value);
                        if (!Number.isFinite(value) || value < 0) continue;
                        firstAudioMs.push(value);
                        addDimension(firstAudioDimensions, parseData(row.metric_data), value, true);
                    }
                    for (const row of responseRows) {
                        const value = Number(row.metric_value);
                        if (!Number.isFinite(value) || value < 0) continue;
                        responseLatencyMs.push(value);
                        addDimension(responseDimensions, parseData(row.metric_data), value, false);
                    }
                    const summarize = (values) => {
                        values.sort((left, right) => left - right);
                        const p95 = values.length
                            ? values[Math.min(values.length - 1, Math.ceil(values.length * 0.95) - 1)]
                            : null;
                        return {
                            average_ms: values.length
                                ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1))
                                : null,
                            p95_ms: p95 === null ? null : Number(p95.toFixed(1)),
                            max_ms: values.length ? Number(values[values.length - 1].toFixed(1)) : null,
                        };
                    };
                    const shapeDimensions = (dimensions) => [...dimensions.values()].map((entry) => {
                        const { total_ms: totalMs, ...safeEntry } = entry;
                        return {
                            ...safeEntry,
                            average_ms: Number((totalMs / entry.count).toFixed(1)),
                            max_ms: Number(entry.max_ms.toFixed(1)),
                        };
                    });
                    const totalSamples = Math.max(0, Number(summary?.total_samples) || 0);
                    const missingAudioCalls = Math.max(0, Number(summary?.missing_audio_calls) || 0);
                    const eligibleCalls = totalSamples + missingAudioCalls;
                    const totalResponseSamples = Math.max(0, Number(summary?.response_total_samples) || 0);
                    const missingResponseTurns = Math.max(0, Number(summary?.missing_response_turns) || 0);
                    const eligibleResponseTurns = totalResponseSamples + missingResponseTurns;
                    const responseSampleWindowTruncated = totalResponseSamples > responseRows.length;
                    const responseStats = summarize(responseLatencyMs);
                    const responseP95Complete = !missingResponseTurns && !responseSampleWindowTruncated;
                    const asrConfidenceSamples = Math.max(0, Number(summary?.asr_confidence_samples) || 0);
                    const asrConfidenceMissing = Math.max(0, Number(summary?.asr_confidence_missing) || 0);
                    const asrConfidenceEligible = asrConfidenceSamples + asrConfidenceMissing;
                    let ttsProviderRows = [];
                    try {
                        const parsedTtsProviderRows = JSON.parse(summary?.tts_by_provider || '[]');
                        if (Array.isArray(parsedTtsProviderRows)) ttsProviderRows = parsedTtsProviderRows;
                    } catch (_) {}
                    let asrConfidenceProviderRows = [];
                    try {
                        const parsedAsrRows = JSON.parse(summary?.asr_confidence_by_provider || '[]');
                        if (Array.isArray(parsedAsrRows)) asrConfidenceProviderRows = parsedAsrRows;
                    } catch (_) {}
                    let toolLatencyRows = [];
                    try {
                        const parsedToolLatencyRows = JSON.parse(summary?.tool_latency_by_dimension || '[]');
                        if (Array.isArray(parsedToolLatencyRows)) toolLatencyRows = parsedToolLatencyRows;
                    } catch (_) {}
                    const ttsByProvider = ttsProviderRows.map((entry) => {
                        const attempts = Math.max(0, Number(entry?.attempts) || 0);
                        const failures = Math.min(attempts, Math.max(0, Number(entry?.failures) || 0));
                        return {
                            provider: ['twilio', 'plivo', 'vonage', 'speko'].includes(entry?.provider)
                                ? entry.provider
                                : 'unknown',
                            attempts,
                            failures,
                            successes: attempts - failures,
                            failure_rate_percent: attempts
                                ? Number(((failures / attempts) * 100).toFixed(1))
                                : null,
                        };
                    });
                    resolve({
                        period_hours: periodHours,
                        first_assistant_audio: {
                            samples: firstAudioMs.length,
                            total_samples: totalSamples,
                            sample_limit: sampleLimit,
                            sample_window_truncated: totalSamples > firstAudioRows.length,
                            calls_without_audio: missingAudioCalls,
                            eligible_calls: eligibleCalls,
                            audio_coverage_percent: eligibleCalls
                                ? Number(((totalSamples / eligibleCalls) * 100).toFixed(1))
                                : null,
                            ...summarize(firstAudioMs),
                            by_provider: shapeDimensions(firstAudioDimensions),
                        },
                        voice_response_latency: {
                            samples: responseLatencyMs.length,
                            total_samples: totalResponseSamples,
                            sample_limit: sampleLimit,
                            sample_window_truncated: responseSampleWindowTruncated,
                            turns_without_audio: missingResponseTurns,
                            eligible_turns: eligibleResponseTurns,
                            audio_coverage_percent: eligibleResponseTurns
                                ? Number(((totalResponseSamples / eligibleResponseTurns) * 100).toFixed(1))
                                : null,
                            target_ms: 800,
                            p95_complete: responseP95Complete,
                            target_p95_met: responseP95Complete && responseStats.p95_ms !== null && responseStats.p95_ms < 800,
                            ...responseStats,
                            by_provider: shapeDimensions(responseDimensions),
                        },
                        transcript_persistence_failures: Math.max(0, Number(summary?.transcript_persistence_failures) || 0),
                        asr_confidence: {
                            samples: asrConfidenceSamples,
                            missing: asrConfidenceMissing,
                            eligible: asrConfidenceEligible,
                            coverage_percent: asrConfidenceEligible
                                ? Number(((asrConfidenceSamples / asrConfidenceEligible) * 100).toFixed(1))
                                : null,
                            average: Number.isFinite(Number(summary?.asr_confidence_average))
                                ? Number(Number(summary.asr_confidence_average).toFixed(3))
                                : null,
                            by_provider: asrConfidenceProviderRows.map((entry) => ({
                                provider: ['twilio', 'plivo', 'vonage', 'speko'].includes(entry?.provider)
                                    ? entry.provider : 'unknown',
                                stt_provider: entry?.stt_provider === 'deepgram' ? 'deepgram' : 'unknown',
                                samples: Math.max(0, Number(entry?.samples) || 0),
                                average: Number.isFinite(Number(entry?.average))
                                    ? Number(Number(entry.average).toFixed(3)) : null,
                            })),
                        },
                        tts_attempts: Math.max(0, Number(summary?.tts_attempts) || 0),
                        tts_failures: Math.max(0, Number(summary?.tts_failures) || 0),
                        tts_successes: Math.max(
                            0,
                            (Number(summary?.tts_attempts) || 0) - (Number(summary?.tts_failures) || 0),
                        ),
                        tts_failure_rate_percent: Number(summary?.tts_attempts) > 0
                            ? Number((((Number(summary?.tts_failures) || 0) / Number(summary.tts_attempts)) * 100).toFixed(1))
                            : null,
                        tts_by_provider: ttsByProvider,
                        tool_execution_latency: {
                            samples: Math.max(0, Number(summary?.tool_latency_samples) || 0),
                            average_ms: Number.isFinite(Number(summary?.tool_latency_average))
                                ? Number(Number(summary.tool_latency_average).toFixed(1)) : null,
                            by_dimension: toolLatencyRows.map((entry) => ({
                                provider: ['twilio', 'plivo', 'vonage', 'speko'].includes(entry?.provider)
                                    ? entry.provider : 'unknown',
                                tool: /^[a-z][a-z0-9_.-]{0,63}$/i.test(String(entry?.tool || ''))
                                    ? String(entry.tool) : 'unknown',
                                outcome: ['success', 'failure'].includes(entry?.outcome)
                                    ? entry.outcome : 'unknown',
                                samples: Math.max(0, Number(entry?.samples) || 0),
                                average_ms: Number.isFinite(Number(entry?.average_ms))
                                    ? Number(Number(entry.average_ms).toFixed(1)) : null,
                                max_ms: Math.max(0, Number(entry?.max_ms) || 0),
                            })),
                        },
                    });
                });
            });
        });
    }

    async createCallJob(job_type, payload = {}, run_at = null) {
        const scheduled = run_at || new Date().toISOString();
        return new Promise((resolve, reject) => {
            const stmt = this.db.prepare(`
                INSERT INTO call_jobs (job_type, payload, run_at)
                VALUES (?, ?, ?)
            `);
            stmt.run([job_type, JSON.stringify(payload || {}), scheduled], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.lastID);
                }
            });
            stmt.finalize();
        });
    }

    async getCallJob(job_id) {
        return new Promise((resolve, reject) => {
            const sql = `SELECT * FROM call_jobs WHERE id = ?`;
            this.db.get(sql, [job_id], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row || null);
                }
            });
        });
    }

    async getCallJobDlqEntryByJobId(job_id) {
        const id = Number(job_id);
        if (!Number.isInteger(id) || id < 1) return null;
        return new Promise((resolve, reject) => {
            this.db.get(
                'SELECT * FROM call_job_dlq WHERE job_id = ? LIMIT 1',
                [id],
                (err, row) => err ? reject(err) : resolve(row || null),
            );
        });
    }

    async listCallJobs({ job_type = null, status = null, limit = 20 } = {}) {
        const clauses = [];
        const params = [];
        if (job_type) {
            clauses.push('job_type = ?');
            params.push(job_type);
        }
        if (status) {
            clauses.push('status = ?');
            params.push(status);
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const sql = `
            SELECT * FROM call_jobs
            ${where}
            ORDER BY run_at ASC
            LIMIT ?
        `;
        params.push(Math.min(100, Math.max(1, Number(limit) || 20)));
        return new Promise((resolve, reject) => {
            this.db.all(sql, params, (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
    }

    async getCallJobStatusSummary(options = {}) {
        const staleAfterMsInput = Number(options.staleAfterMs);
        const staleAfterMs = Number.isFinite(staleAfterMsInput) && staleAfterMsInput >= 0
            ? Math.min(7 * 24 * 60 * 60 * 1000, Math.floor(staleAfterMsInput))
            : 5 * 60 * 1000;
        const staleAfterSeconds = staleAfterMs / 1000;
        const [statusRows, deadLetterCount, overdueRows, staleRows, uncertainOutboundRows] = await Promise.all([
            new Promise((resolve, reject) => {
                this.db.all(
                    'SELECT status, COUNT(*) AS count FROM call_jobs GROUP BY status',
                    (err, rows) => err ? reject(err) : resolve(rows || []),
                );
            }),
            this.countOpenCallJobDlq(),
            new Promise((resolve, reject) => {
                this.db.get(`
                    SELECT COUNT(*) AS count,
                           COALESCE(MAX((julianday('now') - julianday(run_at)) * 86400), 0) AS oldest_age_seconds
                    FROM call_jobs
                    WHERE status = 'pending' AND run_at <= datetime('now')
                `, (err, row) => err ? reject(err) : resolve(row || {}));
            }),
            new Promise((resolve, reject) => {
                this.db.get(`
                    SELECT COUNT(*) AS count,
                           COALESCE(MAX((julianday('now') - julianday(updated_at)) * 86400), 0) AS oldest_age_seconds
                    FROM call_jobs
                    WHERE status = 'running'
                      AND updated_at <= datetime('now', ?)
                `, [`-${staleAfterSeconds} seconds`], (err, row) => err ? reject(err) : resolve(row || {}));
            }),
            new Promise((resolve, reject) => {
                this.db.get(`
                    SELECT COUNT(*) AS count,
                           COALESCE(MAX((julianday('now') - julianday(uncertain_at)) * 86400), 0) AS oldest_age_seconds
                    FROM outbound_call_idempotency
                    WHERE status = 'pending' AND outcome_uncertain = 1
                `, (err, row) => err ? reject(err) : resolve(row || {}));
            }),
        ]);
        const summary = {
            pending: 0,
            running: 0,
            completed: 0,
            failed: 0,
            open_dead_letters: Number(deadLetterCount) || 0,
            overdue_pending: Number(overdueRows.count) || 0,
            oldest_overdue_pending_seconds: Math.max(0, Math.floor(Number(overdueRows.oldest_age_seconds) || 0)),
            stale_running: Number(staleRows.count) || 0,
            oldest_stale_running_seconds: Math.max(0, Math.floor(Number(staleRows.oldest_age_seconds) || 0)),
            stale_running_threshold_seconds: staleAfterSeconds,
            uncertain_outbound_calls: Number(uncertainOutboundRows.count) || 0,
            oldest_uncertain_outbound_call_seconds: Math.max(0, Math.floor(Number(uncertainOutboundRows.oldest_age_seconds) || 0)),
        };
        for (const row of statusRows) {
            if (Object.prototype.hasOwnProperty.call(summary, row.status)) {
                summary[row.status] = Number(row.count) || 0;
            }
        }
        return summary;
    }

    async claimDueCallJobs(limit = 10) {
        const now = new Date().toISOString();
        const rows = await new Promise((resolve, reject) => {
            const sql = `
                SELECT * FROM call_jobs
                WHERE status = 'pending' AND run_at <= ?
                ORDER BY run_at ASC
                LIMIT ?
            `;
            this.db.all(sql, [now, limit], (err, result) => {
                if (err) reject(err);
                else resolve(result || []);
            });
        });

        const claimed = [];
        for (const row of rows) {
            const lockToken = `${now}#${randomUUID()}`;
            const updated = await new Promise((resolve, reject) => {
                const sql = `
                    UPDATE call_jobs
                    SET status = 'running', attempts = attempts + 1, locked_at = ?, updated_at = ?
                    WHERE id = ? AND status = 'pending'
                `;
                this.db.run(sql, [lockToken, now, row.id], function(err) {
                    if (err) reject(err);
                    else resolve(this.changes);
                });
            });
            if (updated) {
                claimed.push({
                    ...row,
                    attempts: (row.attempts || 0) + 1,
                    locked_at: lockToken,
                });
            }
        }
        return claimed;
    }

    async quarantineStaleRunningCallJobs(staleBefore) {
        const cutoff = String(staleBefore || '').trim();
        if (!cutoff || Number.isNaN(Date.parse(cutoff))) {
            throw new Error('A valid stale call-job cutoff is required');
        }
        const marker = 'worker_interrupted_requires_review';
        const reviewMessage = 'Worker stopped before recording the operation outcome; inspect before taking further action.';
        const usesDedicatedConnection = this.dbPath !== ':memory:';
        const connection = usesDedicatedConnection
            ? await new Promise((resolve, reject) => {
                const handle = new sqlite3.Database(this.dbPath, (err) => {
                    if (err) reject(err);
                    else resolve(handle);
                });
            })
            : this.db;
        const run = (sql, params = []) => new Promise((resolve, reject) => {
            connection.run(sql, params, function(err) {
                if (err) reject(err);
                else resolve(this.changes || 0);
            });
        });
        const all = (sql, params = []) => new Promise((resolve, reject) => {
            connection.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || []));
        });
        let transactionStarted = false;
        try {
            await run('PRAGMA busy_timeout = 5000');
            await run('BEGIN IMMEDIATE');
            transactionStarted = true;
            const staleJobs = await all(
                `SELECT * FROM call_jobs
                 WHERE status = 'running'
                   AND locked_at IS NOT NULL
                   AND locked_at <= ?
                 ORDER BY locked_at ASC LIMIT 100`,
                [cutoff],
            );
            let quarantined = 0;
            for (const job of staleJobs) {
                const updatedAt = new Date().toISOString();
                const updated = await run(
                    `UPDATE call_jobs
                     SET status = 'failed', last_error = ?, updated_at = ?,
                         completed_at = COALESCE(completed_at, ?), locked_at = NULL
                     WHERE id = ? AND status = 'running' AND locked_at = ? AND locked_at <= ?`,
                    [marker, updatedAt, updatedAt, job.id, job.locked_at, cutoff],
                );
                if (!updated) continue;
                await run(
                    `INSERT INTO call_job_dlq (
                        job_id, job_type, payload, attempts, last_error,
                        dead_letter_reason, status, updated_at
                     ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
                     ON CONFLICT(job_id) DO UPDATE SET
                        job_type = excluded.job_type,
                        payload = excluded.payload,
                        attempts = excluded.attempts,
                        last_error = CASE
                            WHEN call_job_dlq.dead_letter_reason IN (
                                'ambiguous_outbound_outcome', 'worker_interrupted_requires_review'
                            ) THEN call_job_dlq.last_error
                            ELSE excluded.last_error
                        END,
                        dead_letter_reason = CASE
                            WHEN call_job_dlq.dead_letter_reason IN (
                                'ambiguous_outbound_outcome', 'worker_interrupted_requires_review'
                            ) THEN call_job_dlq.dead_letter_reason
                            ELSE excluded.dead_letter_reason
                        END,
                        status = 'open', updated_at = excluded.updated_at`,
                    [
                        job.id,
                        String(job.job_type || 'unknown'),
                        typeof job.payload === 'string' ? job.payload : JSON.stringify(job.payload || {}),
                        Math.max(0, Number(job.attempts) || 0),
                        reviewMessage,
                        marker,
                        updatedAt,
                    ],
                );
                quarantined += 1;
            }
            await run('COMMIT');
            transactionStarted = false;
            return quarantined;
        } catch (error) {
            if (transactionStarted) await run('ROLLBACK').catch(() => {});
            throw error;
        } finally {
            if (usesDedicatedConnection) {
                await new Promise((resolve) => connection.close(() => resolve()));
            }
        }
    }

    async rescheduleCallJob(job_id, run_at, error = null, expectedLockAt = null) {
        if (!expectedLockAt) return 0;
        const updatedAt = new Date().toISOString();
        return new Promise((resolve, reject) => {
            const sql = `
                UPDATE call_jobs
                SET status = 'pending',
                    run_at = ?,
                    last_error = ?,
                    updated_at = ?,
                    locked_at = NULL
                WHERE id = ? AND status = 'running' AND locked_at = ?
            `;
            this.db.run(sql, [run_at, error, updatedAt, job_id, expectedLockAt], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes);
                }
            });
        });
    }

    async completeCallJob(job_id, status = 'completed', error = null, expectedLockAt = null) {
        if (!expectedLockAt) return 0;
        const updatedAt = new Date().toISOString();
        const completedAt = (status === 'completed' || status === 'failed') ? updatedAt : null;
        return new Promise((resolve, reject) => {
            const sql = `
                UPDATE call_jobs
                SET status = ?,
                    last_error = ?,
                    updated_at = ?,
                    completed_at = COALESCE(?, completed_at),
                    locked_at = NULL
                WHERE id = ? AND status = 'running' AND locked_at = ?
            `;
            this.db.run(sql, [status, error, updatedAt, completedAt, job_id, expectedLockAt], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes);
                }
            });
        });
    }

    async failCallJobToDlq(job = {}, reason = 'non_retryable_error', error = null, expectedLockAt = null) {
        const jobId = Number(job?.id);
        if (!Number.isInteger(jobId) || jobId < 1 || !expectedLockAt) return false;
        const now = new Date().toISOString();
        const payload = typeof job?.payload === 'string'
            ? job.payload
            : JSON.stringify(job?.payload || {});
        const attempts = Math.max(0, Number(job?.attempts) || 0);
        const usesDedicatedConnection = this.dbPath !== ':memory:';
        const connection = usesDedicatedConnection
            ? await new Promise((resolve, reject) => {
                const handle = new sqlite3.Database(this.dbPath, (err) => {
                    if (err) reject(err);
                    else resolve(handle);
                });
            })
            : this.db;
        const run = (sql, params = []) => new Promise((resolve, reject) => {
            connection.run(sql, params, function(err) {
                if (err) reject(err);
                else resolve(this.changes || 0);
            });
        });
        let transactionStarted = false;
        try {
            await run('PRAGMA busy_timeout = 5000');
            await run('BEGIN IMMEDIATE');
            transactionStarted = true;
            const updated = await run(
                `UPDATE call_jobs
                 SET status = 'failed', last_error = ?, updated_at = ?,
                     completed_at = ?, locked_at = NULL
                 WHERE id = ? AND status = 'running' AND locked_at = ?`,
                [error || job?.last_error || null, now, now, jobId, expectedLockAt],
            );
            if (!updated) {
                await run('ROLLBACK');
                transactionStarted = false;
                return false;
            }
            await run(
                `INSERT INTO call_job_dlq (
                    job_id, job_type, payload, attempts, last_error,
                    dead_letter_reason, status, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
                 ON CONFLICT(job_id) DO UPDATE SET
                    job_type = excluded.job_type,
                    payload = excluded.payload,
                    attempts = excluded.attempts,
                    last_error = CASE
                        WHEN call_job_dlq.dead_letter_reason IN (
                            'ambiguous_outbound_outcome', 'worker_interrupted_requires_review'
                        ) THEN call_job_dlq.last_error
                        ELSE excluded.last_error
                    END,
                    dead_letter_reason = CASE
                        WHEN call_job_dlq.dead_letter_reason IN (
                            'ambiguous_outbound_outcome', 'worker_interrupted_requires_review'
                        ) THEN call_job_dlq.dead_letter_reason
                        ELSE excluded.dead_letter_reason
                    END,
                    status = 'open', updated_at = excluded.updated_at`,
                [
                    jobId,
                    String(job?.job_type || 'unknown'),
                    payload,
                    attempts,
                    error || job?.last_error || null,
                    reason || null,
                    now,
                ],
            );
            await run('COMMIT');
            transactionStarted = false;
            return true;
        } catch (failure) {
            if (transactionStarted) await run('ROLLBACK').catch(() => {});
            throw failure;
        } finally {
            if (usesDedicatedConnection) {
                await new Promise((resolve) => connection.close(() => resolve()));
            }
        }
    }

    async updatePendingCallbackJob(job_id, status, run_at = null, error = null) {
        const id = Number(job_id);
        const normalizedStatus = String(status || '').trim().toLowerCase();
        if (!Number.isInteger(id) || id < 1 || !['pending', 'completed', 'failed'].includes(normalizedStatus)) {
            return 0;
        }
        if (normalizedStatus === 'pending' && !run_at) return 0;
        const updatedAt = new Date().toISOString();
        const completedAt = normalizedStatus === 'pending' ? null : updatedAt;
        return new Promise((resolve, reject) => {
            this.db.run(
                `UPDATE call_jobs
                 SET status = ?, run_at = COALESCE(?, run_at), last_error = ?,
                     updated_at = ?, completed_at = ?, locked_at = NULL
                 WHERE id = ? AND job_type = 'callback_call' AND status = 'pending'
                   AND NOT EXISTS (
                     SELECT 1 FROM call_job_dlq WHERE call_job_dlq.job_id = call_jobs.id
                   )`,
                [normalizedStatus, run_at, error, updatedAt, completedAt, id],
                function(err) {
                    if (err) reject(err);
                    else resolve(this.changes || 0);
                },
            );
        });
    }

    async createReviewCase(reviewCase = {}) {
        const status = String(reviewCase?.status || 'open').trim().toLowerCase() || 'open';
        const metadata = reviewCase?.metadata && typeof reviewCase.metadata === 'object'
            ? JSON.stringify(reviewCase.metadata)
            : null;
        const reviewCaseId = await new Promise((resolve, reject) => {
            const stmt = this.db.prepare(`
                INSERT INTO review_cases (
                    call_sid,
                    phone_number,
                    requested_action,
                    reason,
                    notes,
                    source,
                    status,
                    created_by,
                    metadata
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            stmt.run(
                [
                    reviewCase?.call_sid || null,
                    reviewCase?.phone_number || null,
                    reviewCase?.requested_action || null,
                    reviewCase?.reason || null,
                    reviewCase?.notes || null,
                    reviewCase?.source || 'api',
                    status,
                    reviewCase?.created_by || null,
                    metadata,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.lastID);
                    }
                }
            );
            stmt.finalize();
        });
        if (reviewCase?.call_sid) {
            await this.markCallOutcomeAction(reviewCase.call_sid, 'review_case');
        }
        return reviewCaseId;
    }

    async getReviewCase(review_case_id) {
        return new Promise((resolve, reject) => {
            const sql = `SELECT * FROM review_cases WHERE id = ?`;
            this.db.get(sql, [review_case_id], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row || null);
                }
            });
        });
    }

    async listReviewCases({ status = null, limit = 20 } = {}) {
        const clauses = [];
        const params = [];
        if (status) {
            clauses.push('status = ?');
            params.push(status);
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const sql = `
            SELECT * FROM review_cases
            ${where}
            ORDER BY created_at DESC, id DESC
            LIMIT ?
        `;
        params.push(Math.min(100, Math.max(1, Number(limit) || 20)));
        return new Promise((resolve, reject) => {
            this.db.all(sql, params, (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
    }

    async updateReviewCaseStatus(review_case_id, status, updates = {}) {
        const normalizedStatus = String(status || '').trim().toLowerCase();
        const updatedAt = new Date().toISOString();
        const metadata = updates?.metadata && typeof updates.metadata === 'object'
            ? JSON.stringify(updates.metadata)
            : undefined;
        const resolvedAt =
            normalizedStatus === 'resolved' || normalizedStatus === 'closed'
                ? updatedAt
                : null;
        return new Promise((resolve, reject) => {
            const sql = `
                UPDATE review_cases
                SET status = ?,
                    notes = COALESCE(?, notes),
                    metadata = COALESCE(?, metadata),
                    updated_at = ?,
                    resolved_at = CASE
                        WHEN ? IS NOT NULL THEN ?
                        WHEN ? IN ('open', 'in_progress') THEN NULL
                        ELSE resolved_at
                    END
                WHERE id = ?
            `;
            this.db.run(
                sql,
                [
                    normalizedStatus,
                    updates?.notes || null,
                    metadata === undefined ? null : metadata,
                    updatedAt,
                    resolvedAt,
                    resolvedAt,
                    normalizedStatus,
                    review_case_id,
                ],
                function(err) {
                    if (err) {
                        reject(err);
                    } else {
                        resolve(this.changes);
                    }
                }
            );
        });
    }

    async moveCallJobToDlq(job = {}, reason = 'max_attempts_exceeded', error = null) {
        const now = new Date().toISOString();
        const jobId = Number(job?.id);
        if (!Number.isFinite(jobId) || jobId <= 0) {
            throw new Error('Invalid call job id for DLQ');
        }
        const payload = typeof job?.payload === 'string'
            ? job.payload
            : JSON.stringify(job?.payload || {});
        const attempts = Math.max(0, Number(job?.attempts) || 0);
        const sql = `
            INSERT INTO call_job_dlq (
                job_id,
                job_type,
                payload,
                attempts,
                last_error,
                dead_letter_reason,
                status,
                updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
            ON CONFLICT(job_id) DO UPDATE SET
                job_type = excluded.job_type,
                payload = excluded.payload,
                attempts = excluded.attempts,
                last_error = CASE
                    WHEN call_job_dlq.dead_letter_reason IN (
                        'ambiguous_outbound_outcome', 'worker_interrupted_requires_review'
                    ) THEN call_job_dlq.last_error
                    ELSE excluded.last_error
                END,
                dead_letter_reason = CASE
                    WHEN call_job_dlq.dead_letter_reason IN (
                        'ambiguous_outbound_outcome', 'worker_interrupted_requires_review'
                    ) THEN call_job_dlq.dead_letter_reason
                    ELSE excluded.dead_letter_reason
                END,
                status = 'open',
                updated_at = excluded.updated_at
        `;
        return new Promise((resolve, reject) => {
            this.db.run(sql, [
                jobId,
                String(job?.job_type || 'unknown'),
                payload,
                attempts,
                error || job?.last_error || null,
                reason || null,
                now,
            ], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.lastID || jobId);
                }
            });
        });
    }

    async listCallJobDlq({ status = null, limit = 20, offset = 0 } = {}) {
        const params = [];
        const clauses = [];
        if (status && String(status).toLowerCase() !== 'all') {
            clauses.push('status = ?');
            params.push(String(status).toLowerCase());
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const sql = `
            SELECT *
            FROM call_job_dlq
            ${where}
            ORDER BY created_at DESC
            LIMIT ? OFFSET ?
        `;
        params.push(Math.min(100, Math.max(1, Number(limit) || 20)));
        params.push(Math.max(0, Number(offset) || 0));
        return new Promise((resolve, reject) => {
            this.db.all(sql, params, (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
    }

    async listCallJobDlqSummaries({ status = null, limit = 20, offset = 0 } = {}) {
        const params = [];
        const clauses = [];
        if (status && String(status).toLowerCase() !== 'all') {
            clauses.push('status = ?');
            params.push(String(status).toLowerCase());
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const sql = `
            SELECT id, job_id, job_type, attempts, dead_letter_reason, status,
                   created_at, updated_at
            FROM call_job_dlq
            ${where}
            ORDER BY created_at DESC
            LIMIT ? OFFSET ?
        `;
        params.push(Math.min(100, Math.max(1, Number(limit) || 20)));
        params.push(Math.max(0, Number(offset) || 0));
        return new Promise((resolve, reject) => {
            this.db.all(sql, params, (err, rows) => {
                if (err) reject(err);
                else resolve(rows || []);
            });
        });
    }

    async getCallJobDlqEntry(dlqId) {
        return new Promise((resolve, reject) => {
            const sql = 'SELECT * FROM call_job_dlq WHERE id = ?';
            this.db.get(sql, [dlqId], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(row || null);
                }
            });
        });
    }

    async resolveSpekoCallDlqEntry(dlqId, resolution = {}) {
        const id = Number(dlqId);
        const sessionId = String(resolution.sessionId || '').trim().slice(0, 128);
        const reason = String(resolution.reason || '').trim().slice(0, 500);
        const actor = resolution.actor == null ? null : String(resolution.actor).slice(0, 128);
        if (!Number.isInteger(id) || id < 1 || !sessionId || reason.length < 10) {
            throw new Error('A DLQ id, provider session id, and resolution reason are required');
        }
        const run = (sql, params = []) => new Promise((resolve, reject) => this.db.run(sql, params, function(err) {
            if (err) reject(err);
            else resolve({ changes: this.changes || 0 });
        }));
        const get = (sql, params = []) => new Promise((resolve, reject) => this.db.get(sql, params, (err, row) => err ? reject(err) : resolve(row || null)));
        let started = false;
        try {
            await run('BEGIN IMMEDIATE');
            started = true;
            const entry = await get('SELECT id, job_id, job_type, status FROM call_job_dlq WHERE id = ?', [id]);
            if (!entry) {
                await run('ROLLBACK');
                started = false;
                return { status: 'not_found' };
            }
            if (entry.status !== 'open') {
                await run('ROLLBACK');
                started = false;
                return { status: 'not_open' };
            }
            if (!['outbound_call', 'callback_call'].includes(String(entry.job_type || ''))) {
                await run('ROLLBACK');
                started = false;
                return { status: 'unsupported_job' };
            }
            const now = new Date().toISOString();
            const updated = await run(
                `UPDATE call_job_dlq SET status = 'resolved', resolved_at = ?, updated_at = ?
                 WHERE id = ? AND status = 'open'`,
                [now, now, id],
            );
            if (!updated.changes) throw new Error('DLQ entry changed during resolution');
            await run(
                `INSERT INTO service_health_logs (service_name, status, details) VALUES (?, ?, ?)`,
                ['call_jobs', 'dlq_speko_resolved', JSON.stringify({
                    dlq_id: id,
                    job_id: Number(entry.job_id) || null,
                    session_id: sessionId,
                    reason,
                    actor,
                    at: now,
                })],
            );
            await run('COMMIT');
            started = false;
            return { status: 'resolved', dlqId: id, sessionId };
        } catch (error) {
            if (started) await run('ROLLBACK').catch(() => {});
            throw error;
        }
    }

    async countOpenCallJobDlq() {
        return new Promise((resolve, reject) => {
            const sql = `SELECT COUNT(*) AS total FROM call_job_dlq WHERE status = 'open'`;
            this.db.get(sql, [], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(Number(row?.total) || 0);
                }
            });
        });
    }

    async markCallJobDlqReplayed(dlqId, replayJobId) {
        const now = new Date().toISOString();
        return new Promise((resolve, reject) => {
            const sql = `
                UPDATE call_job_dlq
                SET replay_count = replay_count + 1,
                    status = 'replayed',
                    last_replay_job_id = ?,
                    replayed_at = ?,
                    updated_at = ?
                WHERE id = ?
            `;
            this.db.run(sql, [replayJobId || null, now, now, dlqId], function(err) {
                if (err) {
                    reject(err);
                } else {
                    resolve(this.changes || 0);
                }
            });
        });
    }

    async replayCallJobDlqEntry(dlqId, { runAt, maxReplays = 2 } = {}) {
        const id = Number(dlqId);
        const limit = Math.max(1, Number(maxReplays) || 2);
        const replayAt = runAt || new Date().toISOString();
        const run = (sql, params = []) => new Promise((resolve, reject) => {
            this.db.run(sql, params, function(err) {
                if (err) reject(err);
                else resolve({ changes: this.changes || 0, lastID: this.lastID || 0 });
            });
        });
        const get = (sql, params = []) => new Promise((resolve, reject) => {
            this.db.get(sql, params, (err, row) => err ? reject(err) : resolve(row || null));
        });

        let transactionStarted = false;
        try {
            await run('BEGIN IMMEDIATE');
            transactionStarted = true;
            const entry = await get('SELECT * FROM call_job_dlq WHERE id = ?', [id]);
            if (!entry) {
                await run('ROLLBACK');
                transactionStarted = false;
                return { status: 'not_found' };
            }
            if (entry.status !== 'open') {
                await run('ROLLBACK');
                transactionStarted = false;
                return { status: 'already_replayed' };
            }
            const reviewOnlyReason = [
                'ambiguous_outbound_outcome',
                'worker_interrupted_requires_review',
            ].includes(entry.dead_letter_reason);
            const sideEffectingCallJob = ['outbound_call', 'callback_call'].includes(
                String(entry.job_type || '').toLowerCase(),
            );
            if (reviewOnlyReason || sideEffectingCallJob) {
                await run('ROLLBACK');
                transactionStarted = false;
                return {
                    status: 'requires_review',
                    deadLetterReason: reviewOnlyReason
                        ? entry.dead_letter_reason
                        : 'side_effecting_call_requires_review',
                };
            }
            if (Number(entry.replay_count) >= limit) {
                await run('ROLLBACK');
                transactionStarted = false;
                return {
                    status: 'replay_limit_reached',
                    replayCount: Number(entry.replay_count) || 0,
                };
            }

            let payload;
            try {
                payload = entry.payload ? JSON.parse(entry.payload) : {};
            } catch {
                await run('ROLLBACK');
                transactionStarted = false;
                return { status: 'invalid_payload' };
            }
            const created = await run(
                `INSERT INTO call_jobs (job_type, payload, status, run_at, attempts, created_at, updated_at)
                 VALUES (?, ?, 'pending', ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
                [String(entry.job_type || 'unknown'), JSON.stringify(payload), replayAt],
            );
            const replayJobId = created.lastID;
            const updated = await run(
                `UPDATE call_job_dlq
                 SET replay_count = replay_count + 1,
                     status = 'replayed',
                     last_replay_job_id = ?,
                     replayed_at = ?,
                     updated_at = ?
                 WHERE id = ? AND status = 'open' AND replay_count < ?`,
                [replayJobId, replayAt, replayAt, id, limit],
            );
            if (!updated.changes) {
                throw new Error('DLQ entry changed during replay transaction');
            }
            await run('COMMIT');
            transactionStarted = false;
            return {
                status: 'replayed',
                dlqId: id,
                originalJobId: entry.job_id,
                replayJobId,
                replayCount: (Number(entry.replay_count) || 0) + 1,
            };
        } catch (error) {
            if (transactionStarted) await run('ROLLBACK').catch(() => {});
            throw error;
        }
    }

    // FIXED: User session tracking - Using INSERT OR REPLACE instead of ON CONFLICT
    async updateUserSession(telegram_chat_id, call_outcome = null) {
        return new Promise((resolve, reject) => {
            // First try to get existing session
            this.db.get(
                'SELECT * FROM user_sessions WHERE telegram_chat_id = ?',
                [telegram_chat_id],
                (err, existingSession) => {
                    if (err) {
                        reject(err);
                        return;
                    }

                    const success_increment = (call_outcome === 'completed') ? 1 : 0;
                    const failure_increment = (call_outcome && call_outcome !== 'completed') ? 1 : 0;

                    if (existingSession) {
                        // Update existing session
                        const stmt = this.db.prepare(`
                            UPDATE user_sessions 
                            SET total_calls = total_calls + 1,
                                successful_calls = successful_calls + ?,
                                failed_calls = failed_calls + ?,
                                last_activity = datetime('now')
                            WHERE telegram_chat_id = ?
                        `);
                        
                        stmt.run([success_increment, failure_increment, telegram_chat_id], function(err) {
                            if (err) {
                                reject(err);
                            } else {
                                resolve(this.changes);
                            }
                        });
                        stmt.finalize();
                    } else {
                        // Insert new session
                        const stmt = this.db.prepare(`
                            INSERT INTO user_sessions 
                            (telegram_chat_id, total_calls, successful_calls, failed_calls, last_activity)
                            VALUES (?, 1, ?, ?, datetime('now'))
                        `);
                        
                        stmt.run([telegram_chat_id, success_increment, failure_increment], function(err) {
                            if (err) {
                                reject(err);
                            } else {
                                resolve(this.lastID);
                            }
                        });
                        stmt.finalize();
                    }
                }
            );
        });
    }

    // Get enhanced call details
    async getCall(call_sid) {
        return new Promise((resolve, reject) => {
            const sql = `SELECT * FROM calls WHERE call_sid = ?`;
            
            this.db.get(sql, [call_sid], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    this.attachLatestCallDispositions(row ? [row] : [])
                        .then((rows) => resolve(rows[0] || null))
                        .catch(reject);
                }
            });
        });
    }

    async getSpekoCallBySessionId(session_id) {
        const normalizedSessionId = String(session_id || '').trim();
        if (!normalizedSessionId || normalizedSessionId.length > 256) return null;
        const callRow = await new Promise((resolve, reject) => {
            const sql = `
                SELECT call_sid,
                       json_extract(data, '$.speko_agent_id') AS speko_agent_id
                FROM call_states
                WHERE state = 'call_created'
                  AND json_extract(data, '$.provider') = 'speko'
                  AND json_extract(data, '$.provider_metadata.speko_session_id') = ?
                ORDER BY timestamp DESC, sequence_number DESC
                LIMIT 1
            `;
            this.db.get(sql, [normalizedSessionId], (err, row) => {
                if (err) reject(err);
                else resolve(row || null);
            });
        });
        if (!callRow?.call_sid) return null;
        const call = await this.getCall(callRow.call_sid);
        return call ? { ...call, provider: 'speko', speko_agent_id: callRow.speko_agent_id || null } : null;
    }

    async upsertCallOutcome(outcome = {}) {
        const normalizedCallSid = String(outcome.call_sid || outcome.callSid || '').trim();
        if (!normalizedCallSid) {
            throw new Error('call_sid is required');
        }

        const normalizedPrimaryFlow = normalizeCallScriptFlowType(
            outcome.primary_flow || outcome.primaryFlow || '',
        ) || null;
        const normalizedProfile = normalizeRelationshipProfileType(
            outcome.profile_used || outcome.profileUsed || '',
            '',
        ) || null;
        const parsedObjectiveTags = parseObjectiveTags(
            outcome.objective_tags ?? outcome.objectiveTags ?? [],
        );
        const normalizedObjectiveTags = buildObjectiveTagsForFlow(
            normalizedPrimaryFlow,
            Array.isArray(parsedObjectiveTags) ? parsedObjectiveTags : [],
        );
        const normalizedDisposition = (() => {
            const candidate = normalizeCallDispositionForDb(
                outcome.disposition || '',
            );
            return candidate && isValidCallDisposition(candidate) ? candidate : null;
        })();
        const nowIso = new Date().toISOString();
        const callbackActionCreated =
            outcome.callback_action_created === true || outcome.callbackActionCreated === true
                ? 1
                : 0;
        const reviewCaseActionCreated =
            outcome.review_case_action_created === true || outcome.reviewCaseActionCreated === true
                ? 1
                : 0;
        const secureFollowUpActionCreated =
            outcome.secure_follow_up_action_created === true || outcome.secureFollowUpActionCreated === true
                ? 1
                : 0;

        const sql = `
            INSERT INTO call_outcomes (
                call_sid,
                script_used,
                script_version,
                profile_used,
                primary_flow,
                objective_tags,
                provider_used,
                voice_used,
                first_message_version,
                disposition,
                callback_action_created,
                review_case_action_created,
                secure_follow_up_action_created,
                created_at,
                updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(call_sid) DO UPDATE SET
                script_used = COALESCE(excluded.script_used, call_outcomes.script_used),
                script_version = COALESCE(excluded.script_version, call_outcomes.script_version),
                profile_used = COALESCE(excluded.profile_used, call_outcomes.profile_used),
                primary_flow = COALESCE(excluded.primary_flow, call_outcomes.primary_flow),
                objective_tags = COALESCE(excluded.objective_tags, call_outcomes.objective_tags),
                provider_used = COALESCE(excluded.provider_used, call_outcomes.provider_used),
                voice_used = COALESCE(excluded.voice_used, call_outcomes.voice_used),
                first_message_version = COALESCE(excluded.first_message_version, call_outcomes.first_message_version),
                disposition = COALESCE(excluded.disposition, call_outcomes.disposition),
                callback_action_created = CASE
                    WHEN excluded.callback_action_created = 1 THEN 1
                    ELSE call_outcomes.callback_action_created
                END,
                review_case_action_created = CASE
                    WHEN excluded.review_case_action_created = 1 THEN 1
                    ELSE call_outcomes.review_case_action_created
                END,
                secure_follow_up_action_created = CASE
                    WHEN excluded.secure_follow_up_action_created = 1 THEN 1
                    ELSE call_outcomes.secure_follow_up_action_created
                END,
                updated_at = excluded.updated_at
        `;

        await new Promise((resolve, reject) => {
            this.db.run(
                sql,
                [
                    normalizedCallSid,
                    outcome.script_used || outcome.scriptUsed || null,
                    outcome.script_version || outcome.scriptVersion || null,
                    normalizedProfile,
                    normalizedPrimaryFlow,
                    normalizedObjectiveTags.length ? JSON.stringify(normalizedObjectiveTags) : null,
                    outcome.provider_used || outcome.providerUsed || null,
                    outcome.voice_used || outcome.voiceUsed || null,
                    outcome.first_message_version || outcome.firstMessageVersion || null,
                    normalizedDisposition,
                    callbackActionCreated,
                    reviewCaseActionCreated,
                    secureFollowUpActionCreated,
                    nowIso,
                    nowIso,
                ],
                (err) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve();
                    }
                },
            );
        });

        return this.getCallOutcome(normalizedCallSid);
    }

    async getCallOutcome(call_sid) {
        return new Promise((resolve, reject) => {
            const normalizedCallSid = String(call_sid || '').trim();
            if (!normalizedCallSid) {
                resolve(null);
                return;
            }
            const sql = `SELECT * FROM call_outcomes WHERE call_sid = ?`;
            this.db.get(sql, [normalizedCallSid], (err, row) => {
                if (err) {
                    reject(err);
                    return;
                }
                if (!row) {
                    resolve(null);
                    return;
                }
                let objectiveTags = [];
                try {
                    objectiveTags = row.objective_tags ? JSON.parse(row.objective_tags) : [];
                } catch (_) {
                    objectiveTags = [];
                }
                resolve({
                    ...row,
                    objective_tags: Array.isArray(objectiveTags) ? objectiveTags : [],
                    callback_action_created: row.callback_action_created === 1,
                    review_case_action_created: row.review_case_action_created === 1,
                    secure_follow_up_action_created: row.secure_follow_up_action_created === 1,
                });
            });
        });
    }

    async recordCallOutcomeFromCallCreated(call_sid, state = {}) {
        const normalizedCallSid = String(call_sid || '').trim();
        if (!normalizedCallSid) {
            throw new Error('call_sid is required');
        }

        const flowTypes = Array.isArray(state.flow_types) ? state.flow_types : [];
        const primaryFlow =
            normalizeCallScriptFlowType(state.primary_flow || state.flow_type || '') ||
            getPrimaryFlowType({
                ...state,
                flow_types: flowTypes,
            }) ||
            null;
        const objectiveTags = getEffectiveObjectiveTags({
            ...state,
            flow_types: flowTypes,
            flow_type: primaryFlow,
            primary_flow: primaryFlow,
        });

        return this.upsertCallOutcome({
            call_sid: normalizedCallSid,
            script_used: state.script_id || state.script || null,
            script_version: state.script_version || null,
            profile_used:
                state.conversation_profile ||
                state.call_profile ||
                state.purpose ||
                null,
            primary_flow: primaryFlow,
            objective_tags: objectiveTags,
            provider_used: state.provider || null,
            voice_used: state.voice_model || null,
            first_message_version: state.first_message_version || null,
        });
    }

    async markCallOutcomeAction(call_sid, action) {
        const normalizedCallSid = String(call_sid || '').trim();
        if (!normalizedCallSid) {
            throw new Error('call_sid is required');
        }

        const actionFieldMap = {
            callback: 'callback_action_created',
            review_case: 'review_case_action_created',
            secure_follow_up: 'secure_follow_up_action_created',
        };
        const field = actionFieldMap[String(action || '').trim().toLowerCase()];
        if (!field) {
            throw new Error(`Unsupported call outcome action: ${action}`);
        }

        return this.upsertCallOutcome({
            call_sid: normalizedCallSid,
            [field]: true,
        });
    }

    async startCallQualityEvaluationRun(run = {}) {
        const id = String(run.id || '').trim() || randomUUID();
        const callSid = String(run.call_sid || run.callSid || '').trim();
        if (!callSid) throw new Error('call_sid is required');
        const startedAt = run.started_at ? String(run.started_at) : new Date().toISOString();
        return new Promise((resolve, reject) => {
            this.db.run(`
                INSERT INTO call_quality_evaluation_runs (
                    id, call_sid, organization_id, agent_id, agent_revision_id,
                    evaluation_type, status, profile, rubric_version, started_at
                ) VALUES (?, ?, ?, ?, ?, 'post_call_qa', 'running', ?, ?, ?)
            `, [
                id,
                callSid,
                String(run.organization_id || '').trim() || null,
                String(run.agent_id || '').trim() || null,
                String(run.agent_revision_id || '').trim() || null,
                String(run.profile || '').trim() || null,
                String(run.rubric_version || '').trim() || 'post_call_qa_v1',
                startedAt,
            ], function onRun(error) {
                if (error) reject(error);
                else resolve({ ok: true, id, changes: this.changes || 0 });
            });
        });
    }

    async completeCallQualityEvaluationRun(runId, report = {}) {
        const id = String(runId || '').trim();
        if (!id) throw new Error('evaluation id is required');
        const allowedStatuses = new Set(['scored', 'insufficient_transcript', 'skipped', 'failed']);
        const statusValue = String(report.status || 'failed').trim().toLowerCase();
        const status = allowedStatuses.has(statusValue) ? statusValue : 'failed';
        const score = report.score !== null && report.score !== undefined && report.score !== '' &&
            Number.isFinite(Number(report.score))
            ? Math.max(0, Math.min(100, Math.floor(Number(report.score))))
            : null;
        const errorCode = /^[a-z0-9_]{1,80}$/i.test(String(report.error_code || ''))
            ? String(report.error_code).toLowerCase()
            : null;
        return new Promise((resolve, reject) => {
            this.db.run(`
                UPDATE call_quality_evaluation_runs
                SET status = ?, score = ?, passed = ?, shadow_mode = ?, profile = ?,
                    rubric_version = ?, metrics = ?, findings = ?, recommendations = ?,
                    error_code = ?, completed_at = ?
                WHERE id = ? AND status = 'running'
            `, [
                status,
                score,
                report.passed === true ? 1 : 0,
                report.shadow_mode === true ? 1 : 0,
                String(report.profile || '').trim() || null,
                String(report.version || report.rubric_version || 'post_call_qa_v1').trim(),
                JSON.stringify(report.metrics && typeof report.metrics === 'object' ? report.metrics : {}),
                JSON.stringify(Array.isArray(report.findings) ? report.findings : []),
                JSON.stringify(Array.isArray(report.recommendations) ? report.recommendations : []),
                errorCode,
                report.completed_at ? String(report.completed_at) : new Date().toISOString(),
                id,
            ], function onRun(error) {
                if (error) reject(error);
                else resolve({ ok: true, changes: this.changes || 0 });
            });
        });
    }

    async upsertCallQualityReport(report = {}) {
        return new Promise((resolve, reject) => {
            const normalizedCallSid = String(report.call_sid || report.callSid || '').trim();
            if (!normalizedCallSid) {
                reject(new Error('call_sid is required'));
                return;
            }

            const findings = Array.isArray(report.findings) ? report.findings : [];
            const metrics = report.metrics && typeof report.metrics === 'object' ? report.metrics : {};
            const recommendations = Array.isArray(report.recommendations) ? report.recommendations : [];
            const status = String(report.status || 'scored').trim().toLowerCase() || 'scored';
            const score = Number.isFinite(Number(report.score)) ? Math.max(0, Math.min(100, Math.floor(Number(report.score)))) : null;
            const profile = String(report.profile || report.call_profile || '').trim().toLowerCase() || 'general';
            const transcriptTurns = Number.isFinite(Number(metrics.total_turns))
                ? Math.max(0, Math.floor(Number(metrics.total_turns)))
                : 0;
            const userTurns = Number.isFinite(Number(metrics.user_turns))
                ? Math.max(0, Math.floor(Number(metrics.user_turns)))
                : 0;
            const aiTurns = Number.isFinite(Number(metrics.ai_turns))
                ? Math.max(0, Math.floor(Number(metrics.ai_turns)))
                : 0;
            const durationSeconds = Number.isFinite(Number(metrics.duration_seconds))
                ? Math.max(0, Math.floor(Number(metrics.duration_seconds)))
                : 0;
            const passed = report.passed ? 1 : 0;
            const shadowMode = report.shadow_mode === true || report.shadowMode === true ? 1 : 0;
            const modelVersion = String(report.version || report.model_version || 'post_call_qa_v1').trim();
            const evaluatedAt = report.evaluated_at
                ? String(report.evaluated_at)
                : new Date().toISOString();
            const nowIso = new Date().toISOString();

            const sql = `
                INSERT INTO call_quality_reports (
                    call_sid,
                    profile,
                    status,
                    score,
                    passed,
                    shadow_mode,
                    model_version,
                    transcript_turns,
                    user_turns,
                    ai_turns,
                    duration_seconds,
                    findings,
                    metrics,
                    recommendations,
                    evaluated_at,
                    created_at,
                    updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(call_sid) DO UPDATE SET
                    profile = excluded.profile,
                    status = excluded.status,
                    score = excluded.score,
                    passed = excluded.passed,
                    shadow_mode = excluded.shadow_mode,
                    model_version = excluded.model_version,
                    transcript_turns = excluded.transcript_turns,
                    user_turns = excluded.user_turns,
                    ai_turns = excluded.ai_turns,
                    duration_seconds = excluded.duration_seconds,
                    findings = excluded.findings,
                    metrics = excluded.metrics,
                    recommendations = excluded.recommendations,
                    evaluated_at = excluded.evaluated_at,
                    updated_at = excluded.updated_at
            `;

            const params = [
                normalizedCallSid,
                profile,
                status,
                score,
                passed,
                shadowMode,
                modelVersion || 'post_call_qa_v1',
                transcriptTurns,
                userTurns,
                aiTurns,
                durationSeconds,
                JSON.stringify(findings),
                JSON.stringify(metrics),
                JSON.stringify(recommendations),
                evaluatedAt,
                nowIso,
                nowIso,
            ];

            this.db.run(sql, params, function(err) {
                if (err) {
                    reject(err);
                    return;
                }
                resolve({ ok: true, changes: this.changes || 0 });
            });
        });
    }

    async getCallQualityReport(call_sid) {
        return new Promise((resolve, reject) => {
            const normalizedCallSid = String(call_sid || '').trim();
            if (!normalizedCallSid) {
                resolve(null);
                return;
            }
            const sql = `SELECT * FROM call_quality_reports WHERE call_sid = ? LIMIT 1`;
            this.db.get(sql, [normalizedCallSid], (err, row) => {
                if (err) {
                    reject(err);
                    return;
                }
                if (!row) {
                    resolve(null);
                    return;
                }
                const parseJson = (value, fallback) => {
                    if (value === undefined || value === null || value === '') return fallback;
                    try {
                        const parsed = JSON.parse(value);
                        return parsed === undefined ? fallback : parsed;
                    } catch (_error) {
                        return fallback;
                    }
                };
                resolve({
                    ...row,
                    passed: Number(row.passed) === 1,
                    shadow_mode: Number(row.shadow_mode) === 1,
                    findings: parseJson(row.findings, []),
                    metrics: parseJson(row.metrics, {}),
                    recommendations: parseJson(row.recommendations, []),
                });
            });
        });
    }

    async getCallQualitySummary(options = {}) {
        const hoursRaw = Number(options.hours);
        const hours = Number.isFinite(hoursRaw) ? Math.max(1, Math.min(24 * 30, Math.floor(hoursRaw))) : 24 * 7;
        const topFindingsRaw = Number(options.topFindingsLimit);
        const topFindingsLimit = Number.isFinite(topFindingsRaw)
            ? Math.max(3, Math.min(20, Math.floor(topFindingsRaw)))
            : 8;
        const lowScoreRaw = Number(options.lowScoreLimit);
        const lowScoreLimit = Number.isFinite(lowScoreRaw)
            ? Math.max(3, Math.min(50, Math.floor(lowScoreRaw)))
            : 10;
        const sinceExpr = `-${hours} hours`;
        const trendBucket = hours <= 72 ? 'hour' : 'day';
        const trendBucketExpr =
            trendBucket === 'hour'
                ? "strftime('%Y-%m-%dT%H:00:00Z', evaluated_at)"
                : "strftime('%Y-%m-%d', evaluated_at)";

        const queryAll = (sql, params = []) =>
            new Promise((resolve, reject) => {
                this.db.all(sql, params, (err, rows) => {
                    if (err) reject(err);
                    else resolve(rows || []);
                });
            });
        const queryOne = (sql, params = []) =>
            new Promise((resolve, reject) => {
                this.db.get(sql, params, (err, row) => {
                    if (err) reject(err);
                    else resolve(row || null);
                });
            });

        const totals = await queryOne(
            `SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN passed = 1 THEN 1 ELSE 0 END) AS passed,
                AVG(CASE WHEN score IS NOT NULL THEN score END) AS avg_score,
                SUM(CASE WHEN status = 'scored' THEN 1 ELSE 0 END) AS scored,
                SUM(CASE WHEN status = 'insufficient_transcript' THEN 1 ELSE 0 END) AS insufficient_transcript,
                SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped
             FROM call_quality_reports
             WHERE evaluated_at >= datetime('now', ?)`,
            [sinceExpr],
        );

        const statusBreakdown = await queryAll(
            `SELECT status,
                    COUNT(*) AS total,
                    AVG(CASE WHEN score IS NOT NULL THEN score END) AS avg_score,
                    SUM(CASE WHEN passed = 1 THEN 1 ELSE 0 END) AS passed
             FROM call_quality_reports
             WHERE evaluated_at >= datetime('now', ?)
             GROUP BY status
             ORDER BY total DESC`,
            [sinceExpr],
        );

        const profileBreakdown = await queryAll(
            `SELECT COALESCE(NULLIF(profile, ''), 'general') AS profile,
                    COUNT(*) AS total,
                    AVG(CASE WHEN score IS NOT NULL THEN score END) AS avg_score,
                    SUM(CASE WHEN passed = 1 THEN 1 ELSE 0 END) AS passed
             FROM call_quality_reports
             WHERE evaluated_at >= datetime('now', ?)
             GROUP BY COALESCE(NULLIF(profile, ''), 'general')
             ORDER BY total DESC, avg_score DESC`,
            [sinceExpr],
        );

        const lowScoreCalls = await queryAll(
            `SELECT call_sid, profile, status, score, passed, shadow_mode, evaluated_at
             FROM call_quality_reports
             WHERE evaluated_at >= datetime('now', ?)
               AND score IS NOT NULL
             ORDER BY score ASC, evaluated_at DESC
             LIMIT ?`,
            [sinceExpr, lowScoreLimit],
        );

        const trendRows = await queryAll(
            `SELECT ${trendBucketExpr} AS bucket,
                    COUNT(*) AS total,
                    SUM(CASE WHEN passed = 1 THEN 1 ELSE 0 END) AS passed,
                    AVG(CASE WHEN score IS NOT NULL THEN score END) AS avg_score
             FROM call_quality_reports
             WHERE evaluated_at >= datetime('now', ?)
               AND ${trendBucketExpr} IS NOT NULL
             GROUP BY ${trendBucketExpr}
             ORDER BY bucket ASC`,
            [sinceExpr],
        );

        const findingRows = await queryAll(
            `SELECT findings
             FROM call_quality_reports
             WHERE evaluated_at >= datetime('now', ?)
             ORDER BY evaluated_at DESC
             LIMIT 1200`,
            [sinceExpr],
        );
        const findingCounts = new Map();
        for (const row of findingRows) {
            let findings = [];
            try {
                const parsed = JSON.parse(row?.findings || '[]');
                if (Array.isArray(parsed)) findings = parsed;
            } catch (_error) {
                findings = [];
            }
            for (const finding of findings) {
                const key = String(finding || '').trim();
                if (!key) continue;
                findingCounts.set(key, (findingCounts.get(key) || 0) + 1);
            }
        }
        const topFindings = Array.from(findingCounts.entries())
            .sort((left, right) => right[1] - left[1])
            .slice(0, topFindingsLimit)
            .map(([finding, count]) => ({ finding, count }));

        const total = Number(totals?.total || 0);
        const passed = Number(totals?.passed || 0);
        const passRate = total > 0 ? Number(((passed / total) * 100).toFixed(2)) : 0;
        const avgScore = Number.isFinite(Number(totals?.avg_score))
            ? Number(Number(totals.avg_score).toFixed(2))
            : null;

        return {
            window_hours: hours,
            totals: {
                total,
                passed,
                pass_rate: passRate,
                avg_score: avgScore,
                scored: Number(totals?.scored || 0),
                insufficient_transcript: Number(totals?.insufficient_transcript || 0),
                skipped: Number(totals?.skipped || 0),
            },
            status_breakdown: statusBreakdown.map((row) => ({
                status: String(row.status || ''),
                total: Number(row.total || 0),
                passed: Number(row.passed || 0),
                pass_rate: Number(row.total || 0) > 0
                    ? Number(((Number(row.passed || 0) / Number(row.total || 0)) * 100).toFixed(2))
                    : 0,
                avg_score: Number.isFinite(Number(row.avg_score))
                    ? Number(Number(row.avg_score).toFixed(2))
                    : null,
            })),
            profile_breakdown: profileBreakdown.map((row) => ({
                profile: String(row.profile || 'general'),
                total: Number(row.total || 0),
                passed: Number(row.passed || 0),
                pass_rate: Number(row.total || 0) > 0
                    ? Number(((Number(row.passed || 0) / Number(row.total || 0)) * 100).toFixed(2))
                    : 0,
                avg_score: Number.isFinite(Number(row.avg_score))
                    ? Number(Number(row.avg_score).toFixed(2))
                    : null,
            })),
            trend_bucket: trendBucket,
            trend_series: trendRows.map((row) => ({
                bucket: String(row.bucket || ''),
                total: Number(row.total || 0),
                passed: Number(row.passed || 0),
                pass_rate: Number(row.total || 0) > 0
                    ? Number(((Number(row.passed || 0) / Number(row.total || 0)) * 100).toFixed(2))
                    : 0,
                avg_score: Number.isFinite(Number(row.avg_score))
                    ? Number(Number(row.avg_score).toFixed(2))
                    : null,
            })),
            top_findings: topFindings,
            low_score_calls: lowScoreCalls.map((row) => ({
                call_sid: row.call_sid,
                profile: row.profile || 'general',
                status: row.status,
                score: Number.isFinite(Number(row.score)) ? Number(row.score) : null,
                passed: Number(row.passed) === 1,
                shadow_mode: Number(row.shadow_mode) === 1,
                evaluated_at: row.evaluated_at,
            })),
        };
    }

    // Get call transcripts from the legacy or enhanced table. Optional pagination
    // keeps API detail requests bounded while retaining the all-rows default for
    // existing internal processing and QA callers.
    async getCallTranscripts(call_sid, options = {}) {
        const limitRaw = Number(options?.limit);
        const offsetRaw = Number(options?.offset);
        const limit = Number.isFinite(limitRaw) && limitRaw > 0
            ? Math.min(1000, Math.floor(limitRaw))
            : null;
        const offset = Number.isFinite(offsetRaw) && offsetRaw > 0
            ? Math.min(1000000, Math.floor(offsetRaw))
            : 0;
        return new Promise((resolve, reject) => {
            const selectFrom = (tableName) => `
                SELECT * FROM ${tableName}
                WHERE call_sid = ?
                ORDER BY interaction_count ASC, timestamp ASC, id ASC
                ${limit ? "LIMIT ? OFFSET ?" : ""}
            `;
            const queryRows = (tableName, callback) => {
                const params = limit ? [call_sid, limit, offset] : [call_sid];
                this.db.all(selectFrom(tableName), params, callback);
            };
            queryRows("transcripts", (legacyErr, legacyRows) => {
                if (!legacyErr && Array.isArray(legacyRows) && legacyRows.length > 0) {
                    resolve(legacyRows);
                    return;
                }
                queryRows("call_transcripts", (enhancedErr, enhancedRows) => {
                    if (enhancedErr) {
                        if (!legacyErr) {
                            resolve(Array.isArray(legacyRows) ? legacyRows : []);
                            return;
                        }
                        reject(legacyErr);
                        return;
                    }
                    resolve(Array.isArray(enhancedRows) ? enhancedRows : []);
                });
            });
        });
    }

    async getCallTranscriptCount(call_sid) {
        const countFrom = (tableName) => new Promise((resolve, reject) => {
            this.db.get(
                `SELECT COUNT(*) AS count FROM ${tableName} WHERE call_sid = ?`,
                [call_sid],
                (err, row) => err ? reject(err) : resolve(Number(row?.count) || 0),
            );
        });
        try {
            const legacyCount = await countFrom("transcripts");
            if (legacyCount > 0) return legacyCount;
            return await countFrom("call_transcripts");
        } catch (legacyError) {
            try {
                return await countFrom("call_transcripts");
            } catch (_) {
                throw legacyError;
            }
        }
    }

    // Get enhanced calls with comprehensive metrics
    async getCallsWithTranscripts(limit = 50) {
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT c.*, 
                       COUNT(ct.id) as transcript_count,
                       COUNT(CASE WHEN ct.personality_used IS NOT NULL THEN 1 END) as personality_adaptations,
                       GROUP_CONCAT(DISTINCT ct.personality_used) as personalities_used
                FROM calls c
                LEFT JOIN transcripts ct ON c.call_sid = ct.call_sid
                GROUP BY c.call_sid
                ORDER BY c.created_at DESC
                LIMIT ?
            `;
            
            this.db.all(sql, [limit], (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    this.attachLatestCallDispositions(rows || [])
                        .then(resolve)
                        .catch(reject);
                }
            });
        });
    }

    // Get enhanced notification analytics
    async getNotificationAnalytics(days = 7) {
        return new Promise((resolve, reject) => {
            const sql = `
                SELECT 
                    notification_type,
                    SUM(total_count) as total,
                    SUM(success_count) as successful,
                    SUM(failure_count) as failed,
                    AVG(avg_delivery_time_ms) as avg_delivery_time,
                    COUNT(*) as days_active,
                    MAX(updated_at) as last_updated
                FROM notification_metrics 
                WHERE date >= date('now', '-${days} days')
                GROUP BY notification_type
                ORDER BY total DESC
            `;
            
            this.db.all(sql, [], (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    const analytics = {
                        period_days: days,
                        total_notifications: 0,
                        total_successful: 0,
                        total_failed: 0,
                        overall_success_rate: 0,
                        avg_delivery_time_ms: 0,
                        breakdown: rows || []
                    };
                    
                    let totalDeliveryTime = 0;
                    let deliveryTimeCount = 0;
                    
                    analytics.breakdown.forEach(row => {
                        analytics.total_notifications += row.total;
                        analytics.total_successful += row.successful;
                        analytics.total_failed += row.failed;
                        
                        if (row.avg_delivery_time && row.total > 0) {
                            totalDeliveryTime += row.avg_delivery_time * row.total;
                            deliveryTimeCount += row.total;
                        }
                    });
                    
                    if (analytics.total_notifications > 0) {
                        analytics.overall_success_rate = 
                            ((analytics.total_successful / analytics.total_notifications) * 100).toFixed(2);
                    }
                    
                    if (deliveryTimeCount > 0) {
                       analytics.avg_delivery_time_ms = (totalDeliveryTime / deliveryTimeCount).toFixed(2);
                   }
                   
                   resolve(analytics);
               }
           });
       });
   }

   // Get comprehensive call statistics
   async getEnhancedCallStats(hours = 24) {
       return new Promise((resolve, reject) => {
           const sql = `
               SELECT 
                   COUNT(*) as total_calls,
                   COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed_calls,
                   COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed_calls,
                   COUNT(CASE WHEN status = 'busy' THEN 1 END) as busy_calls,
                   COUNT(CASE WHEN status = 'no-answer' THEN 1 END) as no_answer_calls,
                   AVG(duration) as avg_duration,
                   AVG(answer_delay) as avg_answer_delay,
                   AVG(ring_duration) as avg_ring_duration,
                   COUNT(CASE WHEN created_at >= datetime('now', '-${hours} hours') THEN 1 END) as recent_calls,
                   COUNT(DISTINCT user_chat_id) as unique_users
               FROM calls
           `;
           
           this.db.get(sql, [], (err, row) => {
               if (err) {
                   reject(err);
               } else {
                   // Calculate success rate
                   const successRate = row.total_calls > 0 ? 
                       ((row.completed_calls / row.total_calls) * 100).toFixed(2) : 0;
                   
                   resolve({
                       ...row,
                       success_rate: successRate,
                       period_hours: hours
                   });
               }
           });
       });
   }

   // Get service health summary
   async getServiceHealthSummary(hours = 24) {
       return new Promise((resolve, reject) => {
           const sql = `
               SELECT 
                   service_name,
                   status,
                   COUNT(*) as count,
                   MAX(timestamp) as last_occurrence
               FROM service_health_logs 
               WHERE timestamp >= datetime('now', '-${hours} hours')
               GROUP BY service_name, status
               ORDER BY service_name, status
           `;
           
           this.db.all(sql, [], (err, rows) => {
               if (err) {
                   reject(err);
               } else {
                   const summary = {
                       period_hours: hours,
                       services: {},
                       total_events: 0
                   };
                   
                   rows.forEach(row => {
                       if (!summary.services[row.service_name]) {
                           summary.services[row.service_name] = {};
                       }
                       summary.services[row.service_name][row.status] = {
                           count: row.count,
                           last_occurrence: row.last_occurrence
                       };
                       summary.total_events += row.count;
                   });
                   
                   resolve(summary);
               }
           });
       });
   }

   async getGptObservabilitySummary(windowMinutes = 60) {
       const safeWindow = Math.max(1, Math.min(1440, Number(windowMinutes) || 60));
       const windowExpr = `-${safeWindow} minutes`;

       const totals = await new Promise((resolve, reject) => {
           const sql = `
               SELECT
                   COUNT(*) as total,
                   SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) as ok_count,
                   SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed_count,
                   SUM(CASE WHEN status = 'cached' THEN 1 ELSE 0 END) as cached_count,
                   AVG(CASE WHEN duration_ms IS NOT NULL THEN duration_ms END) as avg_duration_ms
               FROM gpt_tool_audit
               WHERE created_at >= datetime('now', ?)
           `;
           this.db.get(sql, [windowExpr], (err, row) => {
               if (err) reject(err);
               else resolve(row || {});
           });
       });

       const byToolRows = await new Promise((resolve, reject) => {
           const sql = `
               SELECT tool_name, status, COUNT(*) as count
               FROM gpt_tool_audit
               WHERE created_at >= datetime('now', ?)
               GROUP BY tool_name, status
               ORDER BY tool_name ASC, status ASC
           `;
           this.db.all(sql, [windowExpr], (err, rows) => {
               if (err) reject(err);
               else resolve(rows || []);
           });
       });

       const sloRows = await new Promise((resolve, reject) => {
           const sql = `
               SELECT status, COUNT(*) as count
               FROM service_health_logs
               WHERE service_name = 'gpt_slo'
                 AND timestamp >= datetime('now', ?)
               GROUP BY status
           `;
           this.db.all(sql, [windowExpr], (err, rows) => {
               if (err) reject(err);
               else resolve(rows || []);
           });
       });

       const circuitRows = await new Promise((resolve, reject) => {
           const sql = `
               SELECT status, COUNT(*) as count
               FROM service_health_logs
               WHERE service_name = 'gpt_tool_circuit'
                 AND timestamp >= datetime('now', ?)
               GROUP BY status
           `;
           this.db.all(sql, [windowExpr], (err, rows) => {
               if (err) reject(err);
               else resolve(rows || []);
           });
       });

       const idemRows = await new Promise((resolve, reject) => {
           const sql = `
               SELECT status, COUNT(*) as count
               FROM gpt_tool_idempotency
               WHERE updated_at >= datetime('now', ?)
               GROUP BY status
           `;
           this.db.all(sql, [windowExpr], (err, rows) => {
               if (err) reject(err);
               else resolve(rows || []);
           });
       });

       const total = Number(totals?.total) || 0;
       const failed = Number(totals?.failed_count) || 0;
       const failureRate = total > 0 ? failed / total : 0;
       const byTool = {};
       byToolRows.forEach((row) => {
           const toolName = String(row.tool_name || 'unknown');
           if (!byTool[toolName]) {
               byTool[toolName] = { ok: 0, failed: 0, cached: 0, other: 0, total: 0 };
           }
           const status = String(row.status || 'other');
           const count = Number(row.count) || 0;
           if (status === 'ok') byTool[toolName].ok += count;
           else if (status === 'failed') byTool[toolName].failed += count;
           else if (status === 'cached') byTool[toolName].cached += count;
           else byTool[toolName].other += count;
           byTool[toolName].total += count;
       });

       const toMap = (rows = []) => rows.reduce((acc, row) => {
           const key = String(row.status || 'unknown');
           acc[key] = Number(row.count) || 0;
           return acc;
       }, {});

       return {
           window_minutes: safeWindow,
           tool_execution: {
               total,
               ok: Number(totals?.ok_count) || 0,
               failed,
               cached: Number(totals?.cached_count) || 0,
               failure_rate: Number(failureRate.toFixed(4)),
               avg_duration_ms: Math.round(Number(totals?.avg_duration_ms) || 0),
               by_tool: byTool
           },
           slo: toMap(sloRows),
           circuits: toMap(circuitRows),
           idempotency: toMap(idemRows)
       };
   }

   // Create SMS messages table
   async initializeSMSTables() {
       return new Promise((resolve, reject) => {
           const createSMSTable = `CREATE TABLE IF NOT EXISTS sms_messages (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               message_sid TEXT UNIQUE NOT NULL,
               to_number TEXT,
               from_number TEXT,
               body TEXT NOT NULL,
               status TEXT DEFAULT 'queued',
               direction TEXT NOT NULL CHECK(direction IN ('inbound', 'outbound')),
               provider TEXT,
               error_code TEXT,
               error_message TEXT,
               ai_response TEXT,
               response_message_sid TEXT,
               user_chat_id TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
           )`;

           const createBulkSMSTable = `CREATE TABLE IF NOT EXISTS bulk_sms_operations (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               total_recipients INTEGER NOT NULL,
               successful INTEGER DEFAULT 0,
               failed INTEGER DEFAULT 0,
               message TEXT NOT NULL,
               user_chat_id TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP
           )`;

           const createSmsOptOutTable = `CREATE TABLE IF NOT EXISTS sms_opt_outs (
               phone_number TEXT PRIMARY KEY,
               reason TEXT,
               opted_out INTEGER DEFAULT 1,
               updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
           )`;

           const createSmsIdempotencyTable = `CREATE TABLE IF NOT EXISTS sms_idempotency (
               idempotency_key TEXT PRIMARY KEY,
               message_sid TEXT,
               to_number TEXT,
               body_hash TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP
           )`;

           const createSmsScriptsTable = `CREATE TABLE IF NOT EXISTS sms_scripts (
               name TEXT PRIMARY KEY,
               description TEXT,
               content TEXT NOT NULL,
               metadata TEXT,
               version INTEGER DEFAULT 1,
               lifecycle_state TEXT DEFAULT 'draft',
               submitted_for_review_at DATETIME,
               reviewed_at DATETIME,
               reviewed_by TEXT,
               review_note TEXT,
               live_at DATETIME,
               live_by TEXT,
               created_by TEXT,
               updated_by TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
           )`;

           const createSmsScriptVersionsTable = `CREATE TABLE IF NOT EXISTS sms_script_versions (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               script_name TEXT NOT NULL,
               version INTEGER NOT NULL,
               snapshot TEXT NOT NULL,
               reason TEXT,
               created_by TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               UNIQUE(script_name, version),
               FOREIGN KEY(script_name) REFERENCES sms_scripts(name) ON DELETE CASCADE
           )`;

           this.db.serialize(() => {
               this.db.run(createSMSTable, (err) => {
                   if (err) {
                       console.error('Error creating SMS table:', err);
                       reject(err);
                       return;
                   }
               });
               
               this.db.run(createBulkSMSTable, (err) => {
                   if (err) {
                       console.error('Error creating bulk SMS table:', err);
                       reject(err);
                       return;
                   }
                   this.db.run(createSmsOptOutTable, (optErr) => {
                       if (optErr) {
                           console.error('Error creating sms_opt_outs table:', optErr);
                           reject(optErr);
                           return;
                       }
                       this.db.run(createSmsIdempotencyTable, (idemErr) => {
                           if (idemErr) {
                               console.error('Error creating sms_idempotency table:', idemErr);
                               reject(idemErr);
                               return;
                           }
                           this.db.run(createSmsScriptsTable, (scriptErr) => {
                               if (scriptErr) {
                                   console.error('Error creating sms_scripts table:', scriptErr);
                                   reject(scriptErr);
                                   return;
                               }
                               this.db.run(createSmsScriptVersionsTable, (versionsErr) => {
                                   if (versionsErr) {
                                       console.error('Error creating sms_script_versions table:', versionsErr);
                                       reject(versionsErr);
                                       return;
                                   }
                                   this.ensureSmsColumns(['provider']).then(() => {
                                       this.ensureSmsScriptColumns([
                                           'version',
                                           'lifecycle_state',
                                           'submitted_for_review_at',
                                           'reviewed_at',
                                           'reviewed_by',
                                           'review_note',
                                           'live_at',
                                           'live_by',
                                       ]).then(() => {
                                           const smsIndexes = [
                                               'CREATE INDEX IF NOT EXISTS idx_sms_messages_status_updated_at ON sms_messages(status, updated_at)',
                                               'CREATE INDEX IF NOT EXISTS idx_sms_messages_direction_updated_at ON sms_messages(direction, updated_at)',
                                               'CREATE INDEX IF NOT EXISTS idx_sms_messages_provider ON sms_messages(provider)',
                                               'CREATE INDEX IF NOT EXISTS idx_sms_scripts_updated_at ON sms_scripts(updated_at)',
                                               'CREATE INDEX IF NOT EXISTS idx_sms_scripts_lifecycle_state ON sms_scripts(lifecycle_state)',
                                               'CREATE INDEX IF NOT EXISTS idx_sms_script_versions_name_version ON sms_script_versions(script_name, version)',
                                           ];
                                           Promise.all(
                                               smsIndexes.map((sql) => new Promise((indexResolve, indexReject) => {
                                                   this.db.run(sql, (indexErr) => {
                                                       if (indexErr) indexReject(indexErr);
                                                       else indexResolve();
                                                   });
                                               })),
                                           ).then(() => {
                                               console.log('✅ SMS tables created successfully');
                                               resolve();
                                           }).catch(reject);
                                       }).catch(reject);
                                   }).catch(reject);
                               });
                           });
                       });
                   });
               });
           });
       });
   }

   async ensureSmsColumns(columns = []) {
       if (!columns.length) return;
       const existing = await new Promise((resolve, reject) => {
           this.db.all('PRAGMA table_info(sms_messages)', (err, rows) => {
               if (err) {
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
       const existingNames = new Set(existing.map((row) => row.name));
       const addColumn = (name, definition) => new Promise((resolve, reject) => {
           this.db.run(`ALTER TABLE sms_messages ADD COLUMN ${name} ${definition}`, (err) => {
               if (err) {
                   if (String(err.message || '').includes('duplicate')) resolve();
                   else reject(err);
               } else {
                   resolve();
               }
           });
       });
       for (const column of columns) {
           if (existingNames.has(column)) continue;
           if (column === 'provider') {
               await addColumn('provider', 'TEXT');
           }
       }
   }

   async ensureSmsScriptColumns(columns = []) {
       if (!columns.length) return;
       const existing = await new Promise((resolve, reject) => {
           this.db.all('PRAGMA table_info(sms_scripts)', (err, rows) => {
               if (err) {
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
       const existingNames = new Set(existing.map((row) => row.name));
       const addColumn = (name, definition) => new Promise((resolve, reject) => {
           this.db.run(`ALTER TABLE sms_scripts ADD COLUMN ${name} ${definition}`, (err) => {
               if (err) {
                   if (String(err.message || '').includes('duplicate')) resolve();
                   else reject(err);
               } else {
                   resolve();
               }
           });
       });
       for (const column of columns) {
           if (existingNames.has(column)) continue;
           if (column === 'version') {
               await addColumn('version', 'INTEGER DEFAULT 1');
           } else if (column === 'lifecycle_state') {
               await addColumn('lifecycle_state', "TEXT DEFAULT 'draft'");
           } else if (column === 'submitted_for_review_at') {
               await addColumn('submitted_for_review_at', 'DATETIME');
           } else if (column === 'reviewed_at') {
               await addColumn('reviewed_at', 'DATETIME');
           } else if (column === 'reviewed_by') {
               await addColumn('reviewed_by', 'TEXT');
           } else if (column === 'review_note') {
               await addColumn('review_note', 'TEXT');
           } else if (column === 'live_at') {
               await addColumn('live_at', 'DATETIME');
           } else if (column === 'live_by') {
               await addColumn('live_by', 'TEXT');
           }
       }
   }

   // Create Email tables
   async initializeEmailTables() {
       return new Promise((resolve, reject) => {
           const createEmailMessagesTable = `CREATE TABLE IF NOT EXISTS email_messages (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               message_id TEXT UNIQUE NOT NULL,
               to_email TEXT NOT NULL,
               from_email TEXT,
               subject TEXT,
               html TEXT,
               text TEXT,
               template_id TEXT,
               variables_json TEXT,
               variables_hash TEXT,
               metadata_json TEXT,
               status TEXT DEFAULT 'queued',
               provider TEXT,
               provider_message_id TEXT,
               provider_response TEXT,
               failure_reason TEXT,
               tenant_id TEXT,
               bulk_job_id TEXT,
               scheduled_at DATETIME,
               last_attempt_at DATETIME,
               next_attempt_at DATETIME,
               retry_count INTEGER DEFAULT 0,
               max_retries INTEGER DEFAULT 5,
               queue_lock_token TEXT,
               queue_lock_expires_at_ms INTEGER,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               sent_at DATETIME,
               delivered_at DATETIME,
               failed_at DATETIME,
               suppressed_reason TEXT
           )`;

           const createEmailEventsTable = `CREATE TABLE IF NOT EXISTS email_events (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               message_id TEXT NOT NULL,
               event_type TEXT NOT NULL,
               provider TEXT,
               timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
               metadata TEXT
           )`;

           const createEmailBulkJobsTable = `CREATE TABLE IF NOT EXISTS email_bulk_jobs (
               job_id TEXT PRIMARY KEY,
               status TEXT DEFAULT 'queued',
               total INTEGER DEFAULT 0,
               queued INTEGER DEFAULT 0,
               sending INTEGER DEFAULT 0,
               sent INTEGER DEFAULT 0,
               failed INTEGER DEFAULT 0,
               delivered INTEGER DEFAULT 0,
               bounced INTEGER DEFAULT 0,
               complained INTEGER DEFAULT 0,
               suppressed INTEGER DEFAULT 0,
               tenant_id TEXT,
               template_id TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               completed_at DATETIME
           )`;

           const createEmailSuppressionTable = `CREATE TABLE IF NOT EXISTS email_suppression (
               email TEXT PRIMARY KEY,
               reason TEXT,
               source TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
           )`;

           const createEmailIdempotencyTable = `CREATE TABLE IF NOT EXISTS email_idempotency (
               idempotency_key TEXT PRIMARY KEY,
               message_id TEXT,
               bulk_job_id TEXT,
               request_hash TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP
           )`;

           const createEmailProviderEventsTable = `CREATE TABLE IF NOT EXISTS email_provider_events (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               event_key TEXT UNIQUE NOT NULL,
               message_id TEXT,
               provider TEXT,
               event_type TEXT,
               reason TEXT,
               payload_json TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP
           )`;

           const createEmailDlqTable = `CREATE TABLE IF NOT EXISTS email_dlq (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               message_id TEXT NOT NULL,
               reason TEXT,
               payload TEXT,
               status TEXT DEFAULT 'open',
               replay_count INTEGER DEFAULT 0,
               replayed_at DATETIME,
               updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               last_replay_error TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP
           )`;

           const createEmailTemplatesTable = `CREATE TABLE IF NOT EXISTS email_templates (
               template_id TEXT PRIMARY KEY,
               subject TEXT,
               html TEXT,
               text TEXT,
               required_vars TEXT,
               version INTEGER DEFAULT 1,
               lifecycle_state TEXT DEFAULT 'draft',
               submitted_for_review_at DATETIME,
               reviewed_at DATETIME,
               reviewed_by TEXT,
               review_note TEXT,
               live_at DATETIME,
               live_by TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
           )`;

           const createEmailTemplateVersionsTable = `CREATE TABLE IF NOT EXISTS email_template_versions (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               template_id TEXT NOT NULL,
               version INTEGER NOT NULL,
               snapshot TEXT NOT NULL,
               reason TEXT,
               created_by TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               UNIQUE(template_id, version),
               FOREIGN KEY(template_id) REFERENCES email_templates(template_id) ON DELETE CASCADE
           )`;

           const createEmailMetricsTable = `CREATE TABLE IF NOT EXISTS email_metrics (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               date TEXT NOT NULL,
               metric_type TEXT NOT NULL,
               total_count INTEGER DEFAULT 0,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               UNIQUE(date, metric_type)
           )`;

           const indexes = [
               'CREATE INDEX IF NOT EXISTS idx_email_messages_status ON email_messages(status)',
               'CREATE INDEX IF NOT EXISTS idx_email_messages_to_email ON email_messages(to_email)',
               'CREATE INDEX IF NOT EXISTS idx_email_messages_bulk_job_id ON email_messages(bulk_job_id)',
               'CREATE INDEX IF NOT EXISTS idx_email_messages_provider_message_id ON email_messages(provider_message_id)',
               'CREATE INDEX IF NOT EXISTS idx_email_messages_created_at ON email_messages(created_at)',
               'CREATE INDEX IF NOT EXISTS idx_email_events_message_id ON email_events(message_id)',
               'CREATE INDEX IF NOT EXISTS idx_email_events_type ON email_events(event_type)',
               'CREATE INDEX IF NOT EXISTS idx_email_events_timestamp ON email_events(timestamp)',
               'CREATE INDEX IF NOT EXISTS idx_email_bulk_status ON email_bulk_jobs(status)',
               'CREATE INDEX IF NOT EXISTS idx_email_bulk_tenant ON email_bulk_jobs(tenant_id)',
               'CREATE INDEX IF NOT EXISTS idx_email_suppression_email ON email_suppression(email)',
               'CREATE INDEX IF NOT EXISTS idx_email_provider_events_key ON email_provider_events(event_key)',
               'CREATE INDEX IF NOT EXISTS idx_email_provider_events_message_id ON email_provider_events(message_id)',
               'CREATE INDEX IF NOT EXISTS idx_email_provider_events_created_at ON email_provider_events(created_at)',
               'CREATE INDEX IF NOT EXISTS idx_email_templates_lifecycle_state ON email_templates(lifecycle_state)',
               'CREATE INDEX IF NOT EXISTS idx_email_template_versions_template_version ON email_template_versions(template_id, version)'
           ];

           this.db.serialize(() => {
               this.db.run(createEmailMessagesTable, (err) => {
                   if (err) {
                       console.error('Error creating email_messages table:', err);
                       reject(err);
                       return;
                   }
               });
               this.db.run(createEmailEventsTable, (err) => {
                   if (err) {
                       console.error('Error creating email_events table:', err);
                       reject(err);
                       return;
                   }
               });
               this.db.run(createEmailBulkJobsTable, (err) => {
                   if (err) {
                       console.error('Error creating email_bulk_jobs table:', err);
                       reject(err);
                       return;
                   }
               });
               this.db.run(createEmailSuppressionTable, (err) => {
                   if (err) {
                       console.error('Error creating email_suppression table:', err);
                       reject(err);
                       return;
                   }
               });
               this.db.run(createEmailIdempotencyTable, (err) => {
                   if (err) {
                       console.error('Error creating email_idempotency table:', err);
                       reject(err);
                       return;
                   }
               });
               this.db.run(createEmailProviderEventsTable, (err) => {
                   if (err) {
                       console.error('Error creating email_provider_events table:', err);
                       reject(err);
                       return;
                   }
               });
               this.db.run(createEmailDlqTable, (err) => {
                   if (err) {
                       console.error('Error creating email_dlq table:', err);
                       reject(err);
                       return;
                   }
               });
               this.db.run(createEmailTemplatesTable, (err) => {
                   if (err) {
                       console.error('Error creating email_templates table:', err);
                       reject(err);
                       return;
                   }
               });
               this.db.run(createEmailTemplateVersionsTable, (versionErr) => {
                   if (versionErr) {
                       console.error('Error creating email_template_versions table:', versionErr);
                       reject(versionErr);
                       return;
                   }
               });
               this.db.run(createEmailMetricsTable, (err) => {
                   if (err) {
                       console.error('Error creating email_metrics table:', err);
                       reject(err);
                       return;
                   }
               });

               let indexErrors = null;
               indexes.forEach((stmt) => {
                   this.db.run(stmt, (err) => {
                       if (err) {
                           indexErrors = err;
                           console.error('Error creating email index:', err);
                       }
                   });
               });
               if (indexErrors) {
                   reject(indexErrors);
                   return;
               }
               this.ensureEmailTemplateColumns([
                   'version',
                   'lifecycle_state',
                   'submitted_for_review_at',
                   'reviewed_at',
                   'reviewed_by',
                   'review_note',
                   'live_at',
                   'live_by',
               ]).then(() => {
                   console.log('✅ Email tables created successfully');
                   resolve();
               }).catch(reject);
           });
       });
   }

   async initializePostCallAutomationTables() {
       const statements = [
           `CREATE TABLE IF NOT EXISTS post_call_automation_rules (
               rule_id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               enabled INTEGER DEFAULT 1,
               trigger_event TEXT NOT NULL,
               conditions_json TEXT,
               actions_json TEXT NOT NULL,
               priority INTEGER DEFAULT 100,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               last_run_at DATETIME
           )`,
           `CREATE TABLE IF NOT EXISTS post_call_automation_runs (
               run_id TEXT PRIMARY KEY,
               rule_id TEXT NOT NULL,
               call_sid TEXT,
               trigger_event TEXT NOT NULL,
               status TEXT NOT NULL,
               actions_json TEXT,
               result_json TEXT,
               error TEXT,
               idempotency_key TEXT UNIQUE,
               payload_json TEXT,
               retry_of_run_id TEXT,
               attempt INTEGER DEFAULT 1,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               completed_at DATETIME
           )`,
           `CREATE TABLE IF NOT EXISTS crm_contact_sync_records (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               provider TEXT NOT NULL,
               local_contact_id TEXT,
               external_contact_id TEXT,
               email TEXT,
               phone TEXT,
               status TEXT,
               payload_json TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
               UNIQUE(provider, local_contact_id)
           )`,
           `CREATE TABLE IF NOT EXISTS crm_activity_sync_events (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               provider TEXT NOT NULL,
               external_contact_id TEXT,
               activity_id TEXT,
               activity_type TEXT,
               status TEXT,
               payload_json TEXT,
               created_at DATETIME DEFAULT CURRENT_TIMESTAMP
           )`,
           'CREATE INDEX IF NOT EXISTS idx_post_call_rules_trigger_enabled ON post_call_automation_rules(trigger_event, enabled)',
           'CREATE INDEX IF NOT EXISTS idx_post_call_rules_priority ON post_call_automation_rules(priority)',
           'CREATE INDEX IF NOT EXISTS idx_post_call_runs_call_sid ON post_call_automation_runs(call_sid)',
           'CREATE INDEX IF NOT EXISTS idx_post_call_runs_idempotency ON post_call_automation_runs(idempotency_key)',
           'CREATE INDEX IF NOT EXISTS idx_crm_contact_sync_email ON crm_contact_sync_records(email)',
           'CREATE INDEX IF NOT EXISTS idx_crm_activity_sync_contact ON crm_activity_sync_events(external_contact_id)',
       ];
       for (const stmt of statements) {
           await new Promise((resolve, reject) => {
               this.db.run(stmt, (err) => {
                   if (err) reject(err);
                   else resolve();
               });
           });
       }
       await this.ensurePostCallAutomationRunColumns();
       console.log('✅ Post-call automation tables created successfully');
   }

   async ensurePostCallAutomationRunColumns() {
       if (this.postCallAutomationRunColumnsEnsured) {
           return;
       }
       const existing = await new Promise((resolve, reject) => {
           this.db.all('PRAGMA table_info(post_call_automation_runs)', (err, rows) => {
               if (err) {
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
       const names = new Set(existing.map((row) => row.name));
       const alterStatements = [];
       if (!names.has('payload_json')) {
           alterStatements.push('ALTER TABLE post_call_automation_runs ADD COLUMN payload_json TEXT');
       }
       if (!names.has('retry_of_run_id')) {
           alterStatements.push('ALTER TABLE post_call_automation_runs ADD COLUMN retry_of_run_id TEXT');
       }
       if (!names.has('attempt')) {
           alterStatements.push('ALTER TABLE post_call_automation_runs ADD COLUMN attempt INTEGER DEFAULT 1');
       }
       for (const stmt of alterStatements) {
           await new Promise((resolve, reject) => {
               this.db.run(stmt, (err) => {
                   if (err) {
                       reject(err);
                   } else {
                       resolve();
                   }
               });
           });
       }
       this.postCallAutomationRunColumnsEnsured = true;
   }

   async ensureEmailDlqColumns() {
       if (this.emailDlqColumnsEnsured) {
           return;
       }
       const existing = await new Promise((resolve, reject) => {
           this.db.all('PRAGMA table_info(email_dlq)', (err, rows) => {
               if (err) {
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
       const names = new Set(existing.map((row) => row.name));
       const alterStatements = [];
       if (!names.has('status')) {
           alterStatements.push(`ALTER TABLE email_dlq ADD COLUMN status TEXT DEFAULT 'open'`);
       }
       if (!names.has('replay_count')) {
           alterStatements.push(`ALTER TABLE email_dlq ADD COLUMN replay_count INTEGER DEFAULT 0`);
       }
       if (!names.has('updated_at')) {
           alterStatements.push(`ALTER TABLE email_dlq ADD COLUMN updated_at DATETIME DEFAULT CURRENT_TIMESTAMP`);
       }
       if (!names.has('replayed_at')) {
           alterStatements.push(`ALTER TABLE email_dlq ADD COLUMN replayed_at DATETIME`);
       }
       if (!names.has('last_replay_error')) {
           alterStatements.push(`ALTER TABLE email_dlq ADD COLUMN last_replay_error TEXT`);
       }
       for (const stmt of alterStatements) {
           await new Promise((resolve, reject) => {
               this.db.run(stmt, (err) => {
                   if (err) {
                       const message = String(err.message || '').toLowerCase();
                       if (message.includes('duplicate column name')) {
                           resolve();
                           return;
                       }
                       reject(err);
                   } else {
                       resolve();
                   }
               });
           });
       }
       await new Promise((resolve, reject) => {
           this.db.run(
               `CREATE INDEX IF NOT EXISTS idx_email_dlq_status ON email_dlq(status)`,
               (err) => {
                   if (err) reject(err);
                   else resolve();
               },
           );
       });
       await new Promise((resolve, reject) => {
           this.db.run(
               `CREATE INDEX IF NOT EXISTS idx_email_dlq_created_at ON email_dlq(created_at)`,
               (err) => {
                   if (err) reject(err);
                   else resolve();
               },
           );
       });
       this.emailDlqColumnsEnsured = true;
   }

   async ensureEmailTemplateColumns(columns = []) {
       if (!columns.length) return;
       const existing = await new Promise((resolve, reject) => {
           this.db.all('PRAGMA table_info(email_templates)', (err, rows) => {
               if (err) {
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
       const names = new Set(existing.map((row) => row.name));
       const addColumn = (name, definition) => new Promise((resolve, reject) => {
           this.db.run(`ALTER TABLE email_templates ADD COLUMN ${name} ${definition}`, (err) => {
               if (err) {
                   const message = String(err.message || '').toLowerCase();
                   if (message.includes('duplicate column name')) {
                       resolve();
                       return;
                   }
                   reject(err);
               } else {
                   resolve();
               }
           });
       });
       for (const column of columns) {
           if (names.has(column)) continue;
           if (column === 'version') {
               await addColumn('version', 'INTEGER DEFAULT 1');
           } else if (column === 'lifecycle_state') {
               await addColumn('lifecycle_state', "TEXT DEFAULT 'draft'");
           } else if (column === 'submitted_for_review_at') {
               await addColumn('submitted_for_review_at', 'DATETIME');
           } else if (column === 'reviewed_at') {
               await addColumn('reviewed_at', 'DATETIME');
           } else if (column === 'reviewed_by') {
               await addColumn('reviewed_by', 'TEXT');
           } else if (column === 'review_note') {
               await addColumn('review_note', 'TEXT');
           } else if (column === 'live_at') {
               await addColumn('live_at', 'DATETIME');
           } else if (column === 'live_by') {
               await addColumn('live_by', 'TEXT');
           }
       }
   }

   async ensureEmailQueueColumns() {
       if (this.emailQueueColumnsEnsured) {
           return;
       }
       const existing = await new Promise((resolve, reject) => {
           this.db.all('PRAGMA table_info(email_messages)', (err, rows) => {
               if (err) {
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
       const names = new Set(existing.map((row) => row.name));
       const alterStatements = [];
       if (!names.has('queue_lock_token')) {
           alterStatements.push('ALTER TABLE email_messages ADD COLUMN queue_lock_token TEXT');
       }
       if (!names.has('queue_lock_expires_at_ms')) {
           alterStatements.push('ALTER TABLE email_messages ADD COLUMN queue_lock_expires_at_ms INTEGER');
       }
       for (const stmt of alterStatements) {
           await new Promise((resolve, reject) => {
               this.db.run(stmt, (err) => {
                   if (err) {
                       const message = String(err.message || '').toLowerCase();
                       if (message.includes('duplicate column name')) {
                           resolve();
                           return;
                       }
                       reject(err);
                   } else {
                       resolve();
                   }
               });
           });
       }
       await new Promise((resolve, reject) => {
           this.db.run(
               'CREATE INDEX IF NOT EXISTS idx_email_messages_queue_lock ON email_messages(queue_lock_expires_at_ms)',
               (err) => {
                   if (err) reject(err);
                   else resolve();
               },
           );
       });
       this.emailQueueColumnsEnsured = true;
   }

   // Save SMS message
   async saveSMSMessage(messageData) {
       return new Promise((resolve, reject) => {
           const sql = `INSERT INTO sms_messages (
               message_sid, to_number, from_number, body, status, 
               direction, provider, ai_response, response_message_sid, user_chat_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

           this.db.run(sql, [
               messageData.message_sid,
               messageData.to_number || null,
               messageData.from_number || null,
               messageData.body,
               messageData.status || 'queued',
               messageData.direction,
               messageData.provider || null,
               messageData.ai_response || null,
               messageData.response_message_sid || null,
               messageData.user_chat_id || null
           ], function (err) {
               if (err) {
                   console.error('Error saving SMS message:', err);
                   reject(err);
               } else {
                   resolve(this.lastID);
               }
           });
       });
   }

   // Update SMS status
   async updateSMSStatus(messageSid, statusData) {
       return new Promise((resolve, reject) => {
           const sql = `UPDATE sms_messages 
               SET status = ?, error_code = ?, error_message = ?, updated_at = CURRENT_TIMESTAMP 
               WHERE message_sid = ?`;

           this.db.run(sql, [
               statusData.status,
               statusData.error_code || null,
               statusData.error_message || null,
               messageSid
           ], function (err) {
               if (err) {
                   console.error('Error updating SMS status:', err);
                   reject(err);
               } else {
                   resolve(this.changes);
               }
           });
       });
   }

   async setSmsOptOut(phoneNumber, reason = null) {
       return new Promise((resolve, reject) => {
           const sql = `INSERT INTO sms_opt_outs (phone_number, reason, opted_out, updated_at)
               VALUES (?, ?, 1, CURRENT_TIMESTAMP)
               ON CONFLICT(phone_number) DO UPDATE SET
               reason = excluded.reason,
               opted_out = 1,
               updated_at = CURRENT_TIMESTAMP`;
           this.db.run(sql, [phoneNumber, reason], function (err) {
               if (err) {
                   console.error('Error setting SMS opt-out:', err);
                   reject(err);
               } else {
                   resolve(true);
               }
           });
       });
   }

   async clearSmsOptOut(phoneNumber) {
       return new Promise((resolve, reject) => {
           const sql = `UPDATE sms_opt_outs SET opted_out = 0, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?`;
           this.db.run(sql, [phoneNumber], function (err) {
               if (err) {
                   console.error('Error clearing SMS opt-out:', err);
                   reject(err);
               } else {
                   resolve(true);
               }
           });
       });
   }

   async isSmsOptedOut(phoneNumber) {
       return new Promise((resolve, reject) => {
           const sql = `SELECT opted_out FROM sms_opt_outs WHERE phone_number = ?`;
           this.db.get(sql, [phoneNumber], (err, row) => {
               if (err) {
                   console.error('Error checking SMS opt-out:', err);
                   reject(err);
               } else {
                   resolve(row ? row.opted_out === 1 : false);
               }
           });
       });
   }

   async saveSmsIdempotency(idempotencyKey, messageSid, toNumber, bodyHash) {
       return new Promise((resolve, reject) => {
           const sql = `INSERT OR IGNORE INTO sms_idempotency (idempotency_key, message_sid, to_number, body_hash)
               VALUES (?, ?, ?, ?)`;
           this.db.run(sql, [idempotencyKey, messageSid, toNumber, bodyHash], function (err) {
               if (err) {
                   console.error('Error saving SMS idempotency:', err);
                   reject(err);
               } else {
                   resolve(true);
               }
           });
       });
   }

   async reserveOutboundCallAdmission(payload = {}) {
       const idempotencyKey = String(payload.idempotency_key || '').trim();
       const actorKey = String(payload.actor_key || '').trim();
       const destinationKey = String(payload.destination_key || '').trim();
       const dailyLimit = Math.floor(Number(payload.daily_limit));
       const concurrencyLimit = Math.floor(Number(payload.concurrency_limit));
       const cooldownMs = Math.max(0, Math.min(7 * 24 * 60 * 60 * 1000, Math.floor(Number(payload.destination_cooldown_ms) || 0)));
       if (
           !idempotencyKey || idempotencyKey.length > 200 ||
           !/^[a-f0-9]{64}$/i.test(actorKey) ||
           !/^[a-f0-9]{64}$/i.test(destinationKey) ||
           !Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 10000 ||
           !Number.isInteger(concurrencyLimit) || concurrencyLimit < 1 || concurrencyLimit > 100
       ) {
           throw new Error('outbound_call_admission_invalid');
       }
       const existingAdmission = await new Promise((resolve, reject) => {
           this.db.get(
               'SELECT actor_key, destination_key FROM outbound_call_admissions WHERE idempotency_key = ? LIMIT 1',
               [idempotencyKey],
               (err, row) => err ? reject(err) : resolve(row || null),
           );
       });
       if (existingAdmission) {
           if (existingAdmission.actor_key !== actorKey || existingAdmission.destination_key !== destinationKey) {
               return { reserved: false, reason: 'duplicate_attempt' };
           }
           return { reserved: true, reused: true };
       }
       const cooldownSeconds = Math.ceil(cooldownMs / 1000);
       const activePredicate = `(
           a.status = 'pending' OR (
               a.status = 'active' AND (
                   a.call_sid IS NULL OR
                   lower(COALESCE(c.status, c.twilio_status, 'unknown')) NOT IN
                       ('completed', 'failed', 'busy', 'no-answer', 'no_answer', 'canceled', 'cancelled')
               )
           )
       )`;
       const insertSql = `
           INSERT OR IGNORE INTO outbound_call_admissions (
               idempotency_key, actor_key, destination_key, status
           )
           SELECT ?, ?, ?, 'pending'
           WHERE (
               SELECT COUNT(*) FROM outbound_call_admissions
               WHERE actor_key = ? AND created_at >= datetime('now', 'start of day')
                 AND status != 'failed'
           ) < ?
             AND (
               SELECT COUNT(*)
               FROM outbound_call_admissions a
               LEFT JOIN calls c ON c.call_sid = a.call_sid
               WHERE a.actor_key = ? AND ${activePredicate}
           ) < ?
             AND (
               ? <= 0 OR NOT EXISTS (
                   SELECT 1 FROM outbound_call_admissions
                   WHERE destination_key = ? AND status != 'failed'
                     AND created_at >= datetime('now', ?)
               )
           )
       `;
       const changes = await new Promise((resolve, reject) => {
           this.db.run(insertSql, [
               idempotencyKey,
               actorKey,
               destinationKey,
               actorKey,
               dailyLimit,
               actorKey,
               concurrencyLimit,
               cooldownSeconds,
               destinationKey,
               `-${cooldownSeconds} seconds`,
           ], function(err) {
               if (err) reject(err);
               else resolve(this.changes || 0);
           });
       });
       if (changes > 0) return { reserved: true };

       const counts = await new Promise((resolve, reject) => {
           this.db.get(`
               SELECT
                   (SELECT COUNT(*) FROM outbound_call_admissions
                    WHERE actor_key = ? AND created_at >= datetime('now', 'start of day')
                      AND status != 'failed') AS daily_count,
                   (SELECT COUNT(*) FROM outbound_call_admissions a
                    LEFT JOIN calls c ON c.call_sid = a.call_sid
                    WHERE a.actor_key = ? AND ${activePredicate}) AS active_count,
                   (SELECT COUNT(*) FROM outbound_call_admissions
                    WHERE destination_key = ? AND status != 'failed'
                      AND created_at >= datetime('now', ?)) AS destination_count
           `, [actorKey, actorKey, destinationKey, `-${cooldownSeconds} seconds`], (err, row) => {
               if (err) reject(err);
               else resolve(row || {});
           });
       });
       const reason = Number(counts.daily_count) >= dailyLimit
           ? 'daily_limit'
           : Number(counts.active_count) >= concurrencyLimit
               ? 'concurrency_limit'
               : cooldownSeconds > 0 && Number(counts.destination_count) > 0
                   ? 'destination_cooldown'
                   : 'duplicate_attempt';
       return {
           reserved: false,
           reason,
           daily_count: Number(counts.daily_count) || 0,
           active_count: Number(counts.active_count) || 0,
           retry_after_seconds: reason === 'destination_cooldown'
               ? cooldownSeconds
               : reason === 'daily_limit'
                   ? Math.max(1, Math.ceil((new Date().setUTCHours(24, 0, 0, 0) - Date.now()) / 1000))
                   : 60,
       };
   }

   async completeOutboundCallAdmission(payload = {}) {
       const idempotencyKey = String(payload.idempotency_key || '').trim();
       if (!idempotencyKey) return 0;
       const status = ['pending', 'active', 'completed', 'failed'].includes(String(payload.status || '').toLowerCase())
           ? String(payload.status || '').toLowerCase()
           : 'pending';
       const callSid = String(payload.call_sid || '').trim() || null;
       return new Promise((resolve, reject) => {
           this.db.run(`
               UPDATE outbound_call_admissions
               SET call_sid = COALESCE(?, call_sid), status = ?, updated_at = CURRENT_TIMESTAMP
               WHERE idempotency_key = ?
           `, [callSid, status, idempotencyKey], function(err) {
               if (err) reject(err);
               else resolve(this.changes || 0);
           });
       });
   }

   async checkAndConsumeOutboundRateLimit({
       scope,
       key,
       limit,
       windowMs,
       nowMs = Date.now(),
   } = {}) {
       const safeLimit = Number(limit);
       const safeWindowMs = Number(windowMs);
       if (!Number.isFinite(safeLimit) || safeLimit <= 0) {
           return { allowed: true, retryAfterMs: 0, count: 0 };
       }
       if (!Number.isFinite(safeWindowMs) || safeWindowMs <= 0) {
           return { allowed: true, retryAfterMs: 0, count: 0 };
       }

       const resolvedScope = String(scope || 'outbound');
       const resolvedKey = String(key || 'anonymous');
       const bucketStart = Math.floor(Number(nowMs) / safeWindowMs) * safeWindowMs;

       const upsertSql = `
           INSERT INTO outbound_rate_limits (scope, actor_key, window_start, count, updated_at)
           VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP)
           ON CONFLICT(scope, actor_key) DO UPDATE SET
               count = CASE
                   WHEN outbound_rate_limits.window_start = excluded.window_start THEN
                       outbound_rate_limits.count + 1
                   ELSE 1
               END,
               window_start = excluded.window_start,
               updated_at = CURRENT_TIMESTAMP
       `;

       await new Promise((resolve, reject) => {
           this.db.run(
               upsertSql,
               [resolvedScope, resolvedKey, bucketStart],
               (err) => {
                   if (err) reject(err);
                   else resolve();
               },
           );
       });

       const row = await new Promise((resolve, reject) => {
           this.db.get(
               `SELECT count, window_start FROM outbound_rate_limits WHERE scope = ? AND actor_key = ?`,
               [resolvedScope, resolvedKey],
               (err, result) => {
                   if (err) reject(err);
                   else resolve(result || null);
               },
           );
       });

       const count = Number(row?.count || 0);
       const windowStart = Number(row?.window_start || bucketStart);
       const retryAfterMs = Math.max(0, windowStart + safeWindowMs - Number(nowMs));
       const allowed = count <= safeLimit;

       const cleanupIntervalMs = Math.max(60000, safeWindowMs * 10);
       if (Number(nowMs) - this.outboundRateLastCleanupMs >= cleanupIntervalMs) {
           this.outboundRateLastCleanupMs = Number(nowMs);
           const staleBeforeMs = Number(nowMs) - Math.max(cleanupIntervalMs, safeWindowMs);
           this.cleanupOutboundRateLimits(staleBeforeMs).catch(() => {});
       }

       return {
           allowed,
           retryAfterMs: allowed ? 0 : retryAfterMs,
           count,
           limit: safeLimit,
           windowStart,
       };
   }

   async cleanupOutboundRateLimits(staleBeforeMs) {
       const threshold = Number(staleBeforeMs);
       if (!Number.isFinite(threshold)) return 0;
       return new Promise((resolve, reject) => {
           this.db.run(
               `DELETE FROM outbound_rate_limits WHERE window_start < ?`,
               [threshold],
               function (err) {
                   if (err) reject(err);
                   else resolve(this.changes || 0);
               },
           );
       });
   }

   async getSmsIdempotency(idempotencyKey) {
       return new Promise((resolve, reject) => {
           const sql = `SELECT * FROM sms_idempotency WHERE idempotency_key = ?`;
           this.db.get(sql, [idempotencyKey], (err, row) => {
               if (err) {
                   console.error('Error fetching SMS idempotency:', err);
                   reject(err);
               } else {
                   resolve(row || null);
               }
           });
       });
   }

   // Log bulk SMS operation
   async logBulkSMSOperation(operationData) {
       return new Promise((resolve, reject) => {
           const sql = `INSERT INTO bulk_sms_operations (
               total_recipients, successful, failed, message, user_chat_id
           ) VALUES (?, ?, ?, ?, ?)`;

           this.db.run(sql, [
               operationData.total_recipients,
               operationData.successful,
               operationData.failed,
               operationData.message,
               operationData.user_chat_id || null
           ], function (err) {
               if (err) {
                   console.error('Error logging bulk SMS operation:', err);
                   reject(err);
               } else {
                   resolve(this.lastID);
               }
           });
       });
   }

   // Get SMS messages
   async getSMSMessages(limit = 50, offset = 0) {
       return new Promise((resolve, reject) => {
           const sql = `SELECT * FROM sms_messages 
               ORDER BY created_at DESC 
               LIMIT ? OFFSET ?`;

           this.db.all(sql, [limit, offset], (err, rows) => {
               if (err) {
                   console.error('Error getting SMS messages:', err);
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
   }

   async getSmsMessagesForReconcile({ statuses = [], olderThanMinutes = 15, limit = 50 } = {}) {
       const normalizedStatuses = Array.isArray(statuses)
           ? statuses
               .map((item) => String(item || '').trim().toLowerCase())
               .filter(Boolean)
           : [];
       if (!normalizedStatuses.length) {
           return [];
       }
       const safeLimit = Math.max(1, Math.min(500, Number(limit) || 50));
       const staleMinutes = Math.max(1, Number(olderThanMinutes) || 15);
       const placeholders = normalizedStatuses.map(() => '?').join(', ');
       const sql = `
           SELECT message_sid, status, provider, error_code, error_message, updated_at
           FROM sms_messages
           WHERE direction = 'outbound'
             AND message_sid IS NOT NULL
             AND LOWER(COALESCE(status, '')) IN (${placeholders})
             AND datetime(updated_at) <= datetime('now', ?)
           ORDER BY datetime(updated_at) ASC
           LIMIT ?
       `;
       const staleExpr = `-${staleMinutes} minutes`;
       return new Promise((resolve, reject) => {
           this.db.all(
               sql,
               [...normalizedStatuses, staleExpr, safeLimit],
               (err, rows) => {
                   if (err) {
                       console.error('Error getting stale SMS messages for reconcile:', err);
                       reject(err);
                   } else {
                       resolve(rows || []);
                   }
               },
           );
       });
   }

   // Get SMS conversation
   async getSMSConversation(phoneNumber, limit = 50) {
       return new Promise((resolve, reject) => {
           const sql = `SELECT * FROM sms_messages 
               WHERE to_number = ? OR from_number = ? 
               ORDER BY created_at ASC 
               LIMIT ?`;

           this.db.all(sql, [phoneNumber, phoneNumber, limit], (err, rows) => {
               if (err) {
                   console.error('Error getting SMS conversation:', err);
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
   }

   normalizeSmsScriptRow(row = {}) {
       if (!row || typeof row !== 'object') return null;
       let metadata = {};
       if (row.metadata) {
           try {
               const parsed = JSON.parse(row.metadata);
               if (parsed && typeof parsed === 'object') {
                   metadata = parsed;
               }
           } catch (_) {
               metadata = {};
           }
       }
       const lifecycle = String(row.lifecycle_state || 'draft').trim().toLowerCase();
       const lifecycleState = ['draft', 'review', 'approved', 'live'].includes(lifecycle)
           ? lifecycle
           : 'draft';
       const parsedVersion = Number(row.version);
       const version = Number.isFinite(parsedVersion) && parsedVersion > 0
           ? Math.max(1, Math.floor(parsedVersion))
           : 1;
       return {
           name: row.name,
           description: row.description || null,
           content: row.content || '',
           metadata,
           version,
           lifecycle_state: lifecycleState,
           submitted_for_review_at: row.submitted_for_review_at || null,
           reviewed_at: row.reviewed_at || null,
           reviewed_by: row.reviewed_by || null,
           review_note: row.review_note || null,
           live_at: row.live_at || null,
           live_by: row.live_by || null,
           is_live: lifecycleState === 'live',
           created_by: row.created_by || null,
           updated_by: row.updated_by || null,
           created_at: row.created_at || null,
           updated_at: row.updated_at || null,
       };
   }

   async listSmsScripts() {
       return new Promise((resolve, reject) => {
           const sql = `
               SELECT name, description, content, metadata, version,
                      lifecycle_state, submitted_for_review_at, reviewed_at, reviewed_by, review_note, live_at, live_by,
                      created_by, updated_by, created_at, updated_at
               FROM sms_scripts
               ORDER BY datetime(updated_at) DESC, name COLLATE NOCASE ASC
           `;
           this.db.all(sql, [], (err, rows) => {
               if (err) {
                   reject(err);
               } else {
                   resolve((rows || []).map((row) => this.normalizeSmsScriptRow(row)).filter(Boolean));
               }
           });
       });
   }

   async getSmsScript(name) {
       return new Promise((resolve, reject) => {
           const sql = `
               SELECT name, description, content, metadata, version,
                      lifecycle_state, submitted_for_review_at, reviewed_at, reviewed_by, review_note, live_at, live_by,
                      created_by, updated_by, created_at, updated_at
               FROM sms_scripts
               WHERE name = ?
           `;
           this.db.get(sql, [name], (err, row) => {
               if (err) {
                   reject(err);
               } else {
                   resolve(row ? this.normalizeSmsScriptRow(row) : null);
               }
           });
       });
   }

   async createSmsScript(payload = {}) {
       const metadata = payload.metadata && typeof payload.metadata === 'object'
           ? JSON.stringify(payload.metadata)
           : null;
       const lifecycle = String(payload.lifecycle_state || 'draft').trim().toLowerCase();
       const lifecycleState = ['draft', 'review', 'approved', 'live'].includes(lifecycle)
           ? lifecycle
           : 'draft';
       const parsedVersion = Number(payload.version);
       const version = Number.isFinite(parsedVersion) && parsedVersion > 0
           ? Math.max(1, Math.floor(parsedVersion))
           : 1;
       return new Promise((resolve, reject) => {
           const sql = `
               INSERT INTO sms_scripts (
                   name, description, content, metadata, version,
                   lifecycle_state, submitted_for_review_at, reviewed_at, reviewed_by, review_note, live_at, live_by,
                   created_by, updated_by, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           `;
           this.db.run(
               sql,
               [
                   payload.name,
                   payload.description || null,
                   payload.content || '',
                   metadata,
                   version,
                   lifecycleState,
                   payload.submitted_for_review_at || null,
                   payload.reviewed_at || null,
                   payload.reviewed_by || null,
                   payload.review_note || null,
                   payload.live_at || null,
                   payload.live_by || null,
                   payload.created_by || null,
                   payload.created_by || payload.updated_by || null,
               ],
               function (err) {
                   if (err) {
                       reject(err);
                   } else {
                       resolve(this.changes || 0);
                   }
               },
           );
       });
   }

   async updateSmsScript(name, payload = {}) {
       const fields = [];
       const values = [];
       if (payload.description !== undefined) {
           fields.push('description = ?');
           values.push(payload.description || null);
       }
       if (payload.content !== undefined) {
           fields.push('content = ?');
           values.push(payload.content || '');
       }
       if (payload.metadata !== undefined) {
           const metadata = payload.metadata && typeof payload.metadata === 'object'
               ? JSON.stringify(payload.metadata)
               : null;
           fields.push('metadata = ?');
           values.push(metadata);
       }
       if (payload.updated_by !== undefined) {
           fields.push('updated_by = ?');
           values.push(payload.updated_by || null);
       }
       if (!fields.length) {
           return 0;
       }
       fields.push('version = COALESCE(version, 1) + 1');
       fields.push('updated_at = CURRENT_TIMESTAMP');
       values.push(name);
       return new Promise((resolve, reject) => {
           const sql = `UPDATE sms_scripts SET ${fields.join(', ')} WHERE name = ?`;
           this.db.run(sql, values, function (err) {
               if (err) {
                   reject(err);
               } else {
                   resolve(this.changes || 0);
               }
           });
       });
   }

   async deleteSmsScript(name) {
       return new Promise((resolve, reject) => {
           this.db.run('DELETE FROM sms_scripts WHERE name = ?', [name], function (err) {
               if (err) {
                   reject(err);
               } else {
                   resolve(this.changes || 0);
               }
           });
       });
   }

   async listSmsScriptVersions(scriptName, limit = 20) {
       const safeLimit = Number.isFinite(Number(limit))
           ? Math.max(1, Math.min(100, Math.floor(Number(limit))))
           : 20;
       return new Promise((resolve, reject) => {
           const sql = `
               SELECT id, script_name, version, snapshot, reason, created_by, created_at
               FROM sms_script_versions
               WHERE script_name = ?
               ORDER BY version DESC
               LIMIT ?
           `;
           this.db.all(sql, [scriptName, safeLimit], (err, rows) => {
               if (err) {
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
   }

   async getSmsScriptVersion(scriptName, version) {
       return new Promise((resolve, reject) => {
           const sql = `
               SELECT id, script_name, version, snapshot, reason, created_by, created_at
               FROM sms_script_versions
               WHERE script_name = ? AND version = ?
               LIMIT 1
           `;
           this.db.get(sql, [scriptName, version], (err, row) => {
               if (err) {
                   reject(err);
               } else {
                   resolve(row || null);
               }
           });
       });
   }

   async saveSmsScriptVersion(scriptName, version, snapshot, options = {}) {
       const safeVersion = Number.isFinite(Number(version))
           ? Math.max(1, Math.floor(Number(version)))
           : 1;
       const reason = options.reason ? String(options.reason).slice(0, 120) : null;
       const createdBy = options.created_by ? String(options.created_by).slice(0, 120) : null;
       const serializedSnapshot = typeof snapshot === 'string'
           ? snapshot
           : JSON.stringify(snapshot || {});
       return new Promise((resolve, reject) => {
           const sql = `
               INSERT INTO sms_script_versions (
                   script_name, version, snapshot, reason, created_by, created_at
               )
               VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
               ON CONFLICT(script_name, version) DO UPDATE SET
                   snapshot = excluded.snapshot,
                   reason = excluded.reason,
                   created_by = excluded.created_by,
                   created_at = CURRENT_TIMESTAMP
           `;
           this.db.run(sql, [scriptName, safeVersion, serializedSnapshot, reason, createdBy], function (err) {
               if (err) {
                   reject(err);
               } else {
                   resolve(this.changes || 0);
               }
           });
       });
   }

   async setSmsScriptLifecycle(scriptName, updates = {}) {
       const fields = [];
       const values = [];
       const mapping = {
           lifecycle_state: 'lifecycle_state',
           submitted_for_review_at: 'submitted_for_review_at',
           reviewed_at: 'reviewed_at',
           reviewed_by: 'reviewed_by',
           review_note: 'review_note',
           live_at: 'live_at',
           live_by: 'live_by',
       };
       Object.entries(mapping).forEach(([key, column]) => {
           if (!Object.prototype.hasOwnProperty.call(updates, key)) return;
           let value = updates[key];
           if (key === 'lifecycle_state') {
               const normalized = String(value || '').trim().toLowerCase();
               value = ['draft', 'review', 'approved', 'live'].includes(normalized)
                   ? normalized
                   : 'draft';
           } else if (key === 'review_note') {
               value = value === null || value === undefined ? null : String(value).slice(0, 500);
           } else {
               value = value === null || value === undefined ? null : String(value);
           }
           fields.push(`${column} = ?`);
           values.push(value);
       });
       if (!fields.length) {
           return 0;
       }
       fields.push('updated_at = CURRENT_TIMESTAMP');
       values.push(scriptName);
       return new Promise((resolve, reject) => {
           const sql = `UPDATE sms_scripts SET ${fields.join(', ')} WHERE name = ?`;
           this.db.run(sql, values, function (err) {
               if (err) {
                   reject(err);
               } else {
                   resolve(this.changes || 0);
               }
           });
       });
   }

   async promoteSmsScriptLive(scriptName, actor = null) {
       const safeActor = actor === null || actor === undefined ? null : String(actor).slice(0, 120);
       return new Promise((resolve, reject) => {
           const dbConn = this.db;
           dbConn.serialize(() => {
               dbConn.run('BEGIN TRANSACTION');
               dbConn.run(
                   `UPDATE sms_scripts
                    SET lifecycle_state = 'approved',
                        live_at = NULL,
                        live_by = NULL,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE lifecycle_state = 'live' AND name != ?`,
                   [scriptName],
                   (demoteErr) => {
                       if (demoteErr) {
                           dbConn.run('ROLLBACK');
                           reject(demoteErr);
                           return;
                       }
                       dbConn.run(
                           `UPDATE sms_scripts
                            SET lifecycle_state = 'live',
                                live_at = CURRENT_TIMESTAMP,
                                live_by = ?,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE name = ?`,
                           [safeActor, scriptName],
                           function (promoteErr) {
                               if (promoteErr) {
                                   dbConn.run('ROLLBACK');
                                   reject(promoteErr);
                                   return;
                               }
                               if (this.changes === 0) {
                                   dbConn.run('ROLLBACK');
                                   resolve(0);
                                   return;
                               }
                               const promotedChanges = this.changes;
                               dbConn.run('COMMIT', (commitErr) => {
                                   if (commitErr) {
                                       dbConn.run('ROLLBACK');
                                       reject(commitErr);
                                   } else {
                                       resolve(promotedChanges);
                                   }
                               });
                           },
                       );
                   },
               );
           });
       });
   }

   async upsertPostCallAutomationRule(rule = {}) {
       return new Promise((resolve, reject) => {
           const sql = `
               INSERT INTO post_call_automation_rules (
                   rule_id, name, enabled, trigger_event, conditions_json, actions_json, priority, created_at, updated_at
               )
               VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
               ON CONFLICT(rule_id) DO UPDATE SET
                   name = excluded.name,
                   enabled = excluded.enabled,
                   trigger_event = excluded.trigger_event,
                   conditions_json = excluded.conditions_json,
                   actions_json = excluded.actions_json,
                   priority = excluded.priority,
                   updated_at = CURRENT_TIMESTAMP
           `;
           this.db.run(
               sql,
               [
                   rule.rule_id,
                   rule.name,
                   rule.enabled === false || rule.enabled === 0 ? 0 : 1,
                   rule.trigger_event,
                   rule.conditions_json || '{}',
                   rule.actions_json || '[]',
                   Number.isFinite(Number(rule.priority)) ? Number(rule.priority) : 100,
               ],
               function (err) {
                   if (err) {
                       console.error('Error upserting post-call automation rule:', err);
                       reject(err);
                   } else {
                       resolve(this.changes || 0);
                   }
               },
           );
       });
   }

   async getPostCallAutomationRule(ruleId) {
       return new Promise((resolve, reject) => {
           this.db.get(
               'SELECT * FROM post_call_automation_rules WHERE rule_id = ?',
               [ruleId],
               (err, row) => {
                   if (err) {
                       console.error('Error fetching post-call automation rule:', err);
                       reject(err);
                   } else {
                       resolve(row || null);
                   }
               },
           );
       });
   }

   async listPostCallAutomationRules(filters = {}) {
       const where = [];
       const params = [];
       if (Object.prototype.hasOwnProperty.call(filters, 'enabled')) {
           where.push('enabled = ?');
           params.push(filters.enabled ? 1 : 0);
       }
       if (filters.trigger_event) {
           where.push('trigger_event = ?');
           params.push(filters.trigger_event);
       }
       const safeLimit = Number.isFinite(Number(filters.limit))
           ? Math.max(1, Math.min(200, Math.floor(Number(filters.limit))))
           : 100;
       params.push(safeLimit);
       const sql = `
           SELECT * FROM post_call_automation_rules
           ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
           ORDER BY priority ASC, updated_at DESC
           LIMIT ?
       `;
       return new Promise((resolve, reject) => {
           this.db.all(sql, params, (err, rows) => {
               if (err) {
                   console.error('Error listing post-call automation rules:', err);
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
   }

   async deletePostCallAutomationRule(ruleId) {
       return new Promise((resolve, reject) => {
           this.db.run(
               'DELETE FROM post_call_automation_rules WHERE rule_id = ?',
               [ruleId],
               function (err) {
                   if (err) {
                       console.error('Error deleting post-call automation rule:', err);
                       reject(err);
                   } else {
                       resolve(this.changes || 0);
                   }
               },
           );
       });
   }

   async recordPostCallAutomationRun(run = {}) {
       return new Promise((resolve, reject) => {
           const sql = `
               INSERT INTO post_call_automation_runs (
                   run_id, rule_id, call_sid, trigger_event, status, actions_json, result_json, error, idempotency_key,
                   payload_json, retry_of_run_id, attempt, created_at, updated_at, completed_at
               )
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)
               ON CONFLICT(run_id) DO UPDATE SET
                   status = excluded.status,
                   actions_json = excluded.actions_json,
                   result_json = excluded.result_json,
                   error = excluded.error,
                   payload_json = excluded.payload_json,
                   retry_of_run_id = excluded.retry_of_run_id,
                   attempt = excluded.attempt,
                   updated_at = CURRENT_TIMESTAMP,
                   completed_at = excluded.completed_at
           `;
           const completedAt = ['completed', 'failed'].includes(String(run.status || '').toLowerCase())
               ? new Date().toISOString()
               : null;
           this.db.run(
               sql,
               [
                   run.run_id,
                   run.rule_id,
                   run.call_sid || null,
                   run.trigger_event,
                   run.status,
                   run.actions_json || null,
                   run.result_json || null,
                   run.error || null,
                   run.idempotency_key || null,
                   run.payload_json || null,
                   run.retry_of_run_id || null,
                   Number.isFinite(Number(run.attempt)) ? Math.max(1, Math.floor(Number(run.attempt))) : 1,
                   completedAt,
               ],
               (err) => {
                   if (err) {
                       console.error('Error recording post-call automation run:', err);
                       reject(err);
                   } else {
                       if (run.rule_id && run.status === 'completed') {
                           this.db.run(
                               'UPDATE post_call_automation_rules SET last_run_at = CURRENT_TIMESTAMP WHERE rule_id = ?',
                               [run.rule_id],
                               (updateErr) => {
                                   if (updateErr) {
                                       console.error('Error updating post-call automation rule last_run_at:', updateErr);
                                       reject(updateErr);
                                   } else {
                                       resolve(true);
                                   }
                               },
                           );
                       } else {
                           resolve(true);
                       }
                   }
               },
           );
       });
   }

   async getPostCallAutomationRun(runId) {
       if (!runId) return null;
       return new Promise((resolve, reject) => {
           this.db.get(
               'SELECT * FROM post_call_automation_runs WHERE run_id = ?',
               [runId],
               (err, row) => {
                   if (err) {
                       console.error('Error fetching post-call automation run:', err);
                       reject(err);
                   } else {
                       resolve(row || null);
                   }
               },
           );
       });
   }

   async listPostCallAutomationRuns(filters = {}) {
       const where = [];
       const params = [];
       if (filters.call_sid) {
           where.push('call_sid = ?');
           params.push(filters.call_sid);
       }
       if (filters.rule_id) {
           where.push('rule_id = ?');
           params.push(filters.rule_id);
       }
       if (filters.status) {
           where.push('status = ?');
           params.push(String(filters.status).toLowerCase());
       }
       if (filters.trigger_event) {
           where.push('trigger_event = ?');
           params.push(filters.trigger_event);
       }
       if (filters.retry_of_run_id) {
           where.push('retry_of_run_id = ?');
           params.push(filters.retry_of_run_id);
       }
       const safeLimit = Number.isFinite(Number(filters.limit))
           ? Math.max(1, Math.min(200, Math.floor(Number(filters.limit))))
           : 100;
       params.push(safeLimit);
       const sql = `
           SELECT * FROM post_call_automation_runs
           ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
           ORDER BY created_at DESC
           LIMIT ?
       `;
       return new Promise((resolve, reject) => {
           this.db.all(sql, params, (err, rows) => {
               if (err) {
                   console.error('Error listing post-call automation runs:', err);
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
   }

   async getPostCallAutomationRunByIdempotency(idempotencyKey) {
       if (!idempotencyKey) return null;
       return new Promise((resolve, reject) => {
           this.db.get(
               'SELECT * FROM post_call_automation_runs WHERE idempotency_key = ?',
               [idempotencyKey],
               (err, row) => {
                   if (err) {
                       console.error('Error fetching post-call automation idempotency record:', err);
                       reject(err);
                   } else {
                       resolve(row || null);
                   }
               },
           );
       });
   }

   async upsertCrmContactSyncRecord(record = {}) {
       return new Promise((resolve, reject) => {
           const sql = `
               INSERT INTO crm_contact_sync_records (
                   provider, local_contact_id, external_contact_id, email, phone, status, payload_json, created_at, updated_at
               )
               VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
               ON CONFLICT(provider, local_contact_id) DO UPDATE SET
                   external_contact_id = excluded.external_contact_id,
                   email = excluded.email,
                   phone = excluded.phone,
                   status = excluded.status,
                   payload_json = excluded.payload_json,
                   updated_at = CURRENT_TIMESTAMP
           `;
           this.db.run(
               sql,
               [
                   record.provider,
                   record.local_contact_id,
                   record.external_contact_id,
                   record.email || null,
                   record.phone || null,
                   record.status || null,
                   record.payload_json || null,
               ],
               function (err) {
                   if (err) {
                       console.error('Error upserting CRM contact sync record:', err);
                       reject(err);
                   } else {
                       resolve(this.changes || 0);
                   }
               },
           );
       });
   }

   async recordCrmActivitySyncEvent(event = {}) {
       return new Promise((resolve, reject) => {
           const sql = `
               INSERT INTO crm_activity_sync_events (
                   provider, external_contact_id, activity_id, activity_type, status, payload_json
               )
               VALUES (?, ?, ?, ?, ?, ?)
           `;
           this.db.run(
               sql,
               [
                   event.provider,
                   event.external_contact_id || null,
                   event.activity_id || null,
                   event.activity_type || null,
                   event.status || null,
                   event.payload_json || null,
               ],
               function (err) {
                   if (err) {
                       console.error('Error recording CRM activity sync event:', err);
                       reject(err);
                   } else {
                       resolve(this.lastID);
                   }
               },
           );
       });
   }

   // Save Email message
   async saveEmailMessage(messageData) {
       return new Promise((resolve, reject) => {
           const sql = `INSERT INTO email_messages (
               message_id, to_email, from_email, subject, html, text,
               template_id, variables_json, variables_hash, metadata_json,
               status, provider, tenant_id, bulk_job_id, scheduled_at, max_retries
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
           this.db.run(sql, [
               messageData.message_id,
               messageData.to_email,
               messageData.from_email || null,
               messageData.subject || null,
               messageData.html || null,
               messageData.text || null,
               messageData.template_id || null,
               messageData.variables_json || null,
               messageData.variables_hash || null,
               messageData.metadata_json || null,
               messageData.status || 'queued',
               messageData.provider || null,
               messageData.tenant_id || null,
               messageData.bulk_job_id || null,
               messageData.scheduled_at || null,
               messageData.max_retries || 5
           ], function (err) {
               if (err) {
                   console.error('Error saving email message:', err);
                   reject(err);
               } else {
                   resolve(this.lastID);
               }
           });
       });
   }

   async getEmailMessage(messageId) {
       return new Promise((resolve, reject) => {
           const sql = `SELECT * FROM email_messages WHERE message_id = ?`;
           this.db.get(sql, [messageId], (err, row) => {
               if (err) {
                   console.error('Error fetching email message:', err);
                   reject(err);
               } else {
                   resolve(row || null);
               }
           });
       });
   }

   async getEmailMessageByProviderId(providerMessageId) {
       return new Promise((resolve, reject) => {
           const sql = `SELECT * FROM email_messages WHERE provider_message_id = ?`;
           this.db.get(sql, [providerMessageId], (err, row) => {
               if (err) {
                   console.error('Error fetching email message by provider id:', err);
                   reject(err);
               } else {
                   resolve(row || null);
               }
           });
       });
   }

   async listEmailEvents(messageId) {
       return new Promise((resolve, reject) => {
           const sql = `SELECT * FROM email_events WHERE message_id = ? ORDER BY timestamp ASC`;
           this.db.all(sql, [messageId], (err, rows) => {
               if (err) {
                   console.error('Error fetching email events:', err);
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
   }

   async addEmailEvent(messageId, eventType, metadata = null, provider = null) {
       return new Promise((resolve, reject) => {
           const sql = `INSERT INTO email_events (message_id, event_type, provider, metadata)
               VALUES (?, ?, ?, ?)`;
           this.db.run(sql, [
               messageId,
               eventType,
               provider || null,
               metadata ? JSON.stringify(metadata) : null
           ], function (err) {
               if (err) {
                   console.error('Error adding email event:', err);
                   reject(err);
               } else {
                   resolve(this.lastID);
               }
           });
       });
   }

   async saveEmailProviderEvent(event = {}) {
       const eventKey = String(event.event_key || event.eventKey || '').trim();
       if (!eventKey) {
           return false;
       }
       return new Promise((resolve, reject) => {
           const sql = `INSERT OR IGNORE INTO email_provider_events (
               event_key, message_id, provider, event_type, reason, payload_json
           ) VALUES (?, ?, ?, ?, ?, ?)`;
           this.db.run(
               sql,
               [
                   eventKey,
                   event.message_id || null,
                   event.provider || null,
                   event.event_type || null,
                   event.reason || null,
                   event.payload_json || null,
               ],
               function (err) {
                   if (err) {
                       console.error('Error saving email provider event:', err);
                       reject(err);
                   } else {
                       resolve((this.changes || 0) > 0);
                   }
               },
           );
       });
   }

   async cleanupExpiredEmailProviderEvents(daysToKeep = 14) {
       const safeDays = Math.max(1, Number(daysToKeep) || 14);
       return new Promise((resolve, reject) => {
           const sql = `DELETE FROM email_provider_events WHERE created_at < datetime('now', ?)`;
           this.db.run(sql, [`-${safeDays} days`], function (err) {
               if (err) {
                   console.error('Error cleaning email provider events:', err);
                   reject(err);
               } else {
                   resolve(this.changes || 0);
               }
           });
       });
   }

   async updateEmailMessageStatus(messageId, updates = {}) {
       return new Promise((resolve, reject) => {
           const fields = [];
           const params = [];
           const setField = (name, value) => {
               fields.push(`${name} = ?`);
               params.push(value);
           };
           if (updates.status) setField('status', updates.status);
           if (Object.prototype.hasOwnProperty.call(updates, 'failure_reason')) setField('failure_reason', updates.failure_reason);
           if (Object.prototype.hasOwnProperty.call(updates, 'provider_message_id')) setField('provider_message_id', updates.provider_message_id);
           if (Object.prototype.hasOwnProperty.call(updates, 'provider_response')) setField('provider_response', updates.provider_response);
           if (Object.prototype.hasOwnProperty.call(updates, 'last_attempt_at')) setField('last_attempt_at', updates.last_attempt_at);
           if (Object.prototype.hasOwnProperty.call(updates, 'next_attempt_at')) setField('next_attempt_at', updates.next_attempt_at);
           if (Object.prototype.hasOwnProperty.call(updates, 'retry_count')) setField('retry_count', updates.retry_count);
           if (Object.prototype.hasOwnProperty.call(updates, 'sent_at')) setField('sent_at', updates.sent_at);
           if (Object.prototype.hasOwnProperty.call(updates, 'delivered_at')) setField('delivered_at', updates.delivered_at);
           if (Object.prototype.hasOwnProperty.call(updates, 'failed_at')) setField('failed_at', updates.failed_at);
           if (Object.prototype.hasOwnProperty.call(updates, 'suppressed_reason')) setField('suppressed_reason', updates.suppressed_reason);
           if (Object.prototype.hasOwnProperty.call(updates, 'queue_lock_token')) setField('queue_lock_token', updates.queue_lock_token);
           if (Object.prototype.hasOwnProperty.call(updates, 'queue_lock_expires_at_ms')) setField('queue_lock_expires_at_ms', updates.queue_lock_expires_at_ms);
           fields.push('updated_at = CURRENT_TIMESTAMP');
           params.push(messageId);
           const sql = `UPDATE email_messages SET ${fields.join(', ')} WHERE message_id = ?`;
           this.db.run(sql, params, function (err) {
               if (err) {
                   console.error('Error updating email message:', err);
                   reject(err);
               } else {
                   resolve(this.changes);
               }
           });
       });
   }

   async getPendingEmailMessages(limit = 10) {
       return new Promise((resolve, reject) => {
           const sql = `SELECT * FROM email_messages
               WHERE status IN ('queued', 'retry')
               AND (scheduled_at IS NULL OR scheduled_at <= CURRENT_TIMESTAMP)
               AND (next_attempt_at IS NULL OR next_attempt_at <= CURRENT_TIMESTAMP)
               ORDER BY created_at ASC
               LIMIT ?`;
           this.db.all(sql, [limit], (err, rows) => {
               if (err) {
                   console.error('Error fetching pending email messages:', err);
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
   }

   async claimPendingEmailMessages(limit = 10, options = {}) {
       await this.ensureEmailQueueColumns();
       const safeLimit = Math.max(1, Math.min(100, Number(limit) || 10));
       const leaseMs = Math.max(1000, Number(options.leaseMs) || 60000);
       const staleSendingMs = Math.max(15000, Number(options.staleSendingMs) || leaseMs * 2);
       const nowMs = Date.now();
       const expiresAtMs = nowMs + leaseMs;
       const token = `emailq_${nowMs}_${Math.random().toString(36).slice(2, 10)}`;

       const sqlClaim = `
           UPDATE email_messages
           SET queue_lock_token = ?, queue_lock_expires_at_ms = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id IN (
               SELECT id
               FROM email_messages
               WHERE (
                   (
                       status IN ('queued', 'retry')
                       AND (scheduled_at IS NULL OR scheduled_at <= CURRENT_TIMESTAMP)
                       AND (next_attempt_at IS NULL OR next_attempt_at <= CURRENT_TIMESTAMP)
                   )
                   OR (
                       status = 'sending'
                       AND last_attempt_at IS NOT NULL
                       AND (strftime('%s', 'now') - strftime('%s', last_attempt_at)) * 1000 >= ?
                   )
               )
               AND (queue_lock_expires_at_ms IS NULL OR queue_lock_expires_at_ms <= ?)
               ORDER BY created_at ASC
               LIMIT ?
           )
       `;

       await new Promise((resolve, reject) => {
           this.db.run(sqlClaim, [token, expiresAtMs, staleSendingMs, nowMs, safeLimit], (err) => {
               if (err) {
                   console.error('Error claiming pending email messages:', err);
                   reject(err);
               } else {
                   resolve();
               }
           });
       });

       return new Promise((resolve, reject) => {
           const sql = `SELECT * FROM email_messages WHERE queue_lock_token = ? ORDER BY created_at ASC`;
           this.db.all(sql, [token], (err, rows) => {
               if (err) {
                   console.error('Error fetching claimed email messages:', err);
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
   }

   async releaseEmailMessageClaim(messageId, lockToken = null) {
       await this.ensureEmailQueueColumns();
       if (!messageId) {
           return 0;
       }
       return new Promise((resolve, reject) => {
           const hasToken = typeof lockToken === 'string' && lockToken.length > 0;
           const sql = hasToken
               ? `UPDATE email_messages
                   SET queue_lock_token = NULL, queue_lock_expires_at_ms = NULL, updated_at = CURRENT_TIMESTAMP
                   WHERE message_id = ? AND queue_lock_token = ?`
               : `UPDATE email_messages
                   SET queue_lock_token = NULL, queue_lock_expires_at_ms = NULL, updated_at = CURRENT_TIMESTAMP
                   WHERE message_id = ?`;
           const params = hasToken ? [messageId, lockToken] : [messageId];
           this.db.run(sql, params, function (err) {
               if (err) {
                   console.error('Error releasing email message claim:', err);
                   reject(err);
               } else {
                   resolve(this.changes || 0);
               }
           });
       });
   }

   async createEmailBulkJob(jobData) {
       return new Promise((resolve, reject) => {
           const sql = `INSERT INTO email_bulk_jobs (
               job_id, status, total, queued, sending, sent, failed, delivered, bounced, complained, suppressed, tenant_id, template_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
           this.db.run(sql, [
               jobData.job_id,
               jobData.status || 'queued',
               jobData.total || 0,
               jobData.queued || 0,
               jobData.sending || 0,
               jobData.sent || 0,
               jobData.failed || 0,
               jobData.delivered || 0,
               jobData.bounced || 0,
               jobData.complained || 0,
               jobData.suppressed || 0,
               jobData.tenant_id || null,
               jobData.template_id || null
           ], function (err) {
               if (err) {
                   console.error('Error creating email bulk job:', err);
                   reject(err);
               } else {
                   resolve(this.lastID);
               }
           });
       });
   }

   async updateEmailBulkJob(jobId, updates = {}) {
       return new Promise((resolve, reject) => {
           const fields = [];
           const params = [];
           const setField = (name, value) => {
               fields.push(`${name} = ?`);
               params.push(value);
           };
           Object.entries(updates).forEach(([key, value]) => {
               setField(key, value);
           });
           fields.push('updated_at = CURRENT_TIMESTAMP');
           params.push(jobId);
           const sql = `UPDATE email_bulk_jobs SET ${fields.join(', ')} WHERE job_id = ?`;
           this.db.run(sql, params, function (err) {
               if (err) {
                   console.error('Error updating email bulk job:', err);
                   reject(err);
               } else {
                   resolve(this.changes);
               }
           });
       });
   }

  async getEmailBulkJob(jobId) {
      return new Promise((resolve, reject) => {
          const sql = `SELECT * FROM email_bulk_jobs WHERE job_id = ?`;
          this.db.get(sql, [jobId], (err, row) => {
              if (err) {
                  console.error('Error fetching email bulk job:', err);
                  reject(err);
              } else {
                  resolve(row || null);
              }
          });
      });
  }

  async getEmailBulkJobs({ limit = 10, offset = 0 } = {}) {
      return new Promise((resolve, reject) => {
          const sql = `SELECT job_id, status, total, queued, sending, sent, failed, delivered, bounced, complained, suppressed, template_id, created_at, updated_at, completed_at
                       FROM email_bulk_jobs
                       ORDER BY created_at DESC
                       LIMIT ? OFFSET ?`;
          this.db.all(sql, [limit, offset], (err, rows) => {
              if (err) {
                  console.error('Error fetching email bulk jobs:', err);
                  reject(err);
              } else {
                  resolve(rows || []);
              }
          });
      });
  }

  async getEmailBulkStats({ hours = 24 } = {}) {
      return new Promise((resolve, reject) => {
          const window = `-${Math.max(hours, 1)} hours`;
          const sql = `SELECT
                           COUNT(*) as total_jobs,
                           COALESCE(SUM(total), 0) as total_recipients,
                           COALESCE(SUM(sent), 0) as sent,
                           COALESCE(SUM(failed), 0) as failed,
                           COALESCE(SUM(delivered), 0) as delivered,
                           COALESCE(SUM(bounced), 0) as bounced,
                           COALESCE(SUM(complained), 0) as complained,
                           COALESCE(SUM(suppressed), 0) as suppressed
                       FROM email_bulk_jobs
                       WHERE created_at >= datetime('now', ?)`;
          this.db.get(sql, [window], (err, row) => {
              if (err) {
                  console.error('Error fetching email bulk stats:', err);
                  reject(err);
              } else {
                  resolve(row || null);
              }
          });
      });
  }

   normalizeEmailTemplateRow(row = {}) {
       if (!row || typeof row !== 'object') return null;
       const lifecycle = String(row.lifecycle_state || 'draft').trim().toLowerCase();
       const lifecycleState = ['draft', 'review', 'approved', 'live'].includes(lifecycle)
           ? lifecycle
           : 'draft';
       const parsedVersion = Number(row.version);
       const version = Number.isFinite(parsedVersion) && parsedVersion > 0
           ? Math.max(1, Math.floor(parsedVersion))
           : 1;
       return {
           ...row,
           version,
           lifecycle_state: lifecycleState,
           submitted_for_review_at: row.submitted_for_review_at || null,
           reviewed_at: row.reviewed_at || null,
           reviewed_by: row.reviewed_by || null,
           review_note: row.review_note || null,
           live_at: row.live_at || null,
           live_by: row.live_by || null,
           is_live: lifecycleState === 'live',
       };
   }

   async getEmailTemplate(templateId) {
       return new Promise((resolve, reject) => {
           const sql = `SELECT * FROM email_templates WHERE template_id = ?`;
           this.db.get(sql, [templateId], (err, row) => {
               if (err) {
                   console.error('Error fetching email template:', err);
                   reject(err);
               } else {
                   resolve(row ? this.normalizeEmailTemplateRow(row) : null);
               }
           });
       });
   }

   async listEmailTemplates(limit = 50) {
       const safeLimit = Number.isFinite(Number(limit))
           ? Math.max(1, Math.min(200, Math.floor(Number(limit))))
           : 50;
       return new Promise((resolve, reject) => {
           const sql = `
               SELECT template_id, subject, html, text, required_vars, version,
                      lifecycle_state, submitted_for_review_at, reviewed_at, reviewed_by, review_note, live_at, live_by,
                      created_at, updated_at
               FROM email_templates
               ORDER BY updated_at DESC
               LIMIT ?
           `;
           this.db.all(sql, [safeLimit], (err, rows) => {
               if (err) {
                   console.error('Error listing email templates:', err);
                   reject(err);
               } else {
                   resolve((rows || []).map((row) => this.normalizeEmailTemplateRow(row)).filter(Boolean));
               }
           });
       });
   }

   async createEmailTemplate(payload) {
       const {
           template_id,
           subject = '',
           html = '',
           text = '',
           required_vars = null,
           version = 1,
           lifecycle_state = 'draft',
           submitted_for_review_at = null,
           reviewed_at = null,
           reviewed_by = null,
           review_note = null,
           live_at = null,
           live_by = null,
       } = payload || {};
       const parsedVersion = Number(version);
       const normalizedVersion = Number.isFinite(parsedVersion) && parsedVersion > 0
           ? Math.max(1, Math.floor(parsedVersion))
           : 1;
       const lifecycle = String(lifecycle_state || 'draft').trim().toLowerCase();
       const lifecycleState = ['draft', 'review', 'approved', 'live'].includes(lifecycle)
           ? lifecycle
           : 'draft';
       return new Promise((resolve, reject) => {
           const sql = `
               INSERT INTO email_templates (
                   template_id, subject, html, text, required_vars, version,
                   lifecycle_state, submitted_for_review_at, reviewed_at, reviewed_by, review_note, live_at, live_by,
                   created_at, updated_at
               )
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           `;
           this.db.run(
               sql,
               [
                   template_id,
                   subject,
                   html,
                   text,
                   required_vars,
                   normalizedVersion,
                   lifecycleState,
                   submitted_for_review_at,
                   reviewed_at,
                   reviewed_by,
                   review_note,
                   live_at,
                   live_by,
               ],
               function (err) {
                   if (err) {
                       console.error('Error creating email template:', err);
                       reject(err);
                   } else {
                       resolve(this.changes);
                   }
               }
           );
       });
   }

   async updateEmailTemplate(templateId, payload) {
       const fields = [];
       const values = [];
       const mapping = {
           subject: 'subject',
           html: 'html',
           text: 'text',
           required_vars: 'required_vars'
       };
       Object.entries(mapping).forEach(([key, column]) => {
           if (payload[key] !== undefined) {
               fields.push(`${column} = ?`);
               values.push(payload[key]);
           }
       });
       if (!fields.length) {
           return 0;
       }
       fields.push('version = COALESCE(version, 1) + 1');
       fields.push('updated_at = CURRENT_TIMESTAMP');
       values.push(templateId);
       return new Promise((resolve, reject) => {
           const sql = `UPDATE email_templates SET ${fields.join(', ')} WHERE template_id = ?`;
           this.db.run(sql, values, function (err) {
               if (err) {
                   console.error('Error updating email template:', err);
                   reject(err);
               } else {
                   resolve(this.changes);
               }
           });
       });
   }

   async deleteEmailTemplate(templateId) {
       return new Promise((resolve, reject) => {
           this.db.run('DELETE FROM email_templates WHERE template_id = ?', [templateId], function (err) {
               if (err) {
                   console.error('Error deleting email template:', err);
                   reject(err);
               } else {
                   resolve(this.changes);
               }
           });
       });
   }

   async listEmailTemplateVersions(templateId, limit = 20) {
       const safeLimit = Number.isFinite(Number(limit))
           ? Math.max(1, Math.min(100, Math.floor(Number(limit))))
           : 20;
       return new Promise((resolve, reject) => {
           const sql = `
               SELECT id, template_id, version, snapshot, reason, created_by, created_at
               FROM email_template_versions
               WHERE template_id = ?
               ORDER BY version DESC
               LIMIT ?
           `;
           this.db.all(sql, [templateId, safeLimit], (err, rows) => {
               if (err) {
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
   }

   async getEmailTemplateVersion(templateId, version) {
       return new Promise((resolve, reject) => {
           const sql = `
               SELECT id, template_id, version, snapshot, reason, created_by, created_at
               FROM email_template_versions
               WHERE template_id = ? AND version = ?
               LIMIT 1
           `;
           this.db.get(sql, [templateId, version], (err, row) => {
               if (err) {
                   reject(err);
               } else {
                   resolve(row || null);
               }
           });
       });
   }

   async saveEmailTemplateVersion(templateId, version, snapshot, options = {}) {
       const safeVersion = Number.isFinite(Number(version))
           ? Math.max(1, Math.floor(Number(version)))
           : 1;
       const reason = options.reason ? String(options.reason).slice(0, 120) : null;
       const createdBy = options.created_by ? String(options.created_by).slice(0, 120) : null;
       const serializedSnapshot = typeof snapshot === 'string'
           ? snapshot
           : JSON.stringify(snapshot || {});
       return new Promise((resolve, reject) => {
           const sql = `
               INSERT INTO email_template_versions (
                   template_id, version, snapshot, reason, created_by, created_at
               )
               VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
               ON CONFLICT(template_id, version) DO UPDATE SET
                   snapshot = excluded.snapshot,
                   reason = excluded.reason,
                   created_by = excluded.created_by,
                   created_at = CURRENT_TIMESTAMP
           `;
           this.db.run(sql, [templateId, safeVersion, serializedSnapshot, reason, createdBy], function (err) {
               if (err) {
                   reject(err);
               } else {
                   resolve(this.changes || 0);
               }
           });
       });
   }

   async setEmailTemplateLifecycle(templateId, updates = {}) {
       const fields = [];
       const values = [];
       const mapping = {
           lifecycle_state: 'lifecycle_state',
           submitted_for_review_at: 'submitted_for_review_at',
           reviewed_at: 'reviewed_at',
           reviewed_by: 'reviewed_by',
           review_note: 'review_note',
           live_at: 'live_at',
           live_by: 'live_by',
       };
       Object.entries(mapping).forEach(([key, column]) => {
           if (!Object.prototype.hasOwnProperty.call(updates, key)) return;
           let value = updates[key];
           if (key === 'lifecycle_state') {
               const normalized = String(value || '').trim().toLowerCase();
               value = ['draft', 'review', 'approved', 'live'].includes(normalized)
                   ? normalized
                   : 'draft';
           } else if (key === 'review_note') {
               value = value === null || value === undefined ? null : String(value).slice(0, 500);
           } else {
               value = value === null || value === undefined ? null : String(value);
           }
           fields.push(`${column} = ?`);
           values.push(value);
       });
       if (!fields.length) {
           return 0;
       }
       fields.push('updated_at = CURRENT_TIMESTAMP');
       values.push(templateId);
       return new Promise((resolve, reject) => {
           const sql = `UPDATE email_templates SET ${fields.join(', ')} WHERE template_id = ?`;
           this.db.run(sql, values, function (err) {
               if (err) {
                   reject(err);
               } else {
                   resolve(this.changes || 0);
               }
           });
       });
   }

   async promoteEmailTemplateLive(templateId, actor = null) {
       const safeActor = actor === null || actor === undefined ? null : String(actor).slice(0, 120);
       return new Promise((resolve, reject) => {
           const dbConn = this.db;
           dbConn.serialize(() => {
               dbConn.run('BEGIN TRANSACTION');
               dbConn.run(
                   `UPDATE email_templates
                    SET lifecycle_state = 'approved',
                        live_at = NULL,
                        live_by = NULL,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE lifecycle_state = 'live' AND template_id != ?`,
                   [templateId],
                   (demoteErr) => {
                       if (demoteErr) {
                           dbConn.run('ROLLBACK');
                           reject(demoteErr);
                           return;
                       }
                       dbConn.run(
                           `UPDATE email_templates
                            SET lifecycle_state = 'live',
                                live_at = CURRENT_TIMESTAMP,
                                live_by = ?,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE template_id = ?`,
                           [safeActor, templateId],
                           function (promoteErr) {
                               if (promoteErr) {
                                   dbConn.run('ROLLBACK');
                                   reject(promoteErr);
                                   return;
                               }
                               if (this.changes === 0) {
                                   dbConn.run('ROLLBACK');
                                   resolve(0);
                                   return;
                               }
                               const promotedChanges = this.changes;
                               dbConn.run('COMMIT', (commitErr) => {
                                   if (commitErr) {
                                       dbConn.run('ROLLBACK');
                                       reject(commitErr);
                                   } else {
                                       resolve(promotedChanges);
                                   }
                               });
                           },
                       );
                   },
               );
           });
       });
   }

   async reserveEmailIdempotency(idempotencyKey, requestHash, bulkJobId = null) {
       const key = String(idempotencyKey || '').trim();
       if (!key) {
           throw new Error('Idempotency key is required');
       }
       const hash = requestHash || null;
       const dbInstance = this;
       return new Promise((resolve, reject) => {
           const sql = `INSERT OR IGNORE INTO email_idempotency (
               idempotency_key, message_id, bulk_job_id, request_hash
           ) VALUES (?, NULL, ?, ?)`;
           this.db.run(sql, [key, bulkJobId || null, hash], function (insertErr) {
               if (insertErr) {
                   console.error('Error reserving email idempotency key:', insertErr);
                   reject(insertErr);
                   return;
               }
               const inserted = (this.changes || 0) > 0;
               dbInstance.getEmailIdempotency(key)
                   .then((record) => {
                       resolve({ inserted, record });
                   })
                   .catch(reject);
           });
       });
   }

   async finalizeEmailIdempotency(idempotencyKey, messageId = null, bulkJobId = null, requestHash = null) {
       const key = String(idempotencyKey || '').trim();
       if (!key) {
           throw new Error('Idempotency key is required');
       }
       return new Promise((resolve, reject) => {
           const sql = `
               INSERT INTO email_idempotency (idempotency_key, message_id, bulk_job_id, request_hash)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(idempotency_key) DO UPDATE SET
                   message_id = COALESCE(email_idempotency.message_id, excluded.message_id),
                   bulk_job_id = COALESCE(email_idempotency.bulk_job_id, excluded.bulk_job_id),
                   request_hash = COALESCE(email_idempotency.request_hash, excluded.request_hash)
           `;
           this.db.run(
               sql,
               [key, messageId || null, bulkJobId || null, requestHash || null],
               function (err) {
                   if (err) {
                       console.error('Error finalizing email idempotency key:', err);
                       reject(err);
                   } else {
                       resolve((this.changes || 0) > 0);
                   }
               },
           );
       });
   }

   async clearPendingEmailIdempotency(idempotencyKey) {
       const key = String(idempotencyKey || '').trim();
       if (!key) {
           return 0;
       }
       return new Promise((resolve, reject) => {
           const sql = `
               DELETE FROM email_idempotency
               WHERE idempotency_key = ?
                 AND message_id IS NULL
           `;
           this.db.run(sql, [key], function (err) {
               if (err) {
                   console.error('Error clearing pending email idempotency:', err);
                   reject(err);
               } else {
                   resolve(this.changes || 0);
               }
           });
       });
   }

   async saveEmailIdempotency(idempotencyKey, messageId, bulkJobId, requestHash) {
       return this.finalizeEmailIdempotency(
           idempotencyKey,
           messageId || null,
           bulkJobId || null,
           requestHash || null,
       );
   }

   async getEmailIdempotency(idempotencyKey) {
       return new Promise((resolve, reject) => {
           const sql = `SELECT * FROM email_idempotency WHERE idempotency_key = ?`;
           this.db.get(sql, [idempotencyKey], (err, row) => {
               if (err) {
                   console.error('Error fetching email idempotency:', err);
                   reject(err);
               } else {
                   resolve(row || null);
               }
           });
       });
   }

   async isEmailSuppressed(email) {
       return new Promise((resolve, reject) => {
           const sql = `SELECT reason FROM email_suppression WHERE email = ?`;
           this.db.get(sql, [email], (err, row) => {
               if (err) {
                   console.error('Error checking email suppression:', err);
                   reject(err);
               } else {
                   resolve(row || null);
               }
           });
       });
   }

   async setEmailSuppression(email, reason = null, source = null) {
       return new Promise((resolve, reject) => {
           const sql = `INSERT INTO email_suppression (email, reason, source, created_at, updated_at)
               VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
               ON CONFLICT(email) DO UPDATE SET
               reason = excluded.reason,
               source = excluded.source,
               updated_at = CURRENT_TIMESTAMP`;
           this.db.run(sql, [email, reason, source], function (err) {
               if (err) {
                   console.error('Error setting email suppression:', err);
                   reject(err);
               } else {
                   resolve(true);
               }
           });
       });
   }

   async clearEmailSuppression(email) {
       return new Promise((resolve, reject) => {
           const sql = `DELETE FROM email_suppression WHERE email = ?`;
           this.db.run(sql, [email], function (err) {
               if (err) {
                   console.error('Error clearing email suppression:', err);
                   reject(err);
               } else {
                   resolve(true);
               }
           });
       });
   }

   async insertEmailDlq(messageId, reason, payload = null) {
       await this.ensureEmailDlqColumns();
       return new Promise((resolve, reject) => {
           const sql = `INSERT INTO email_dlq (message_id, reason, payload, status, updated_at)
               VALUES (?, ?, ?, 'open', CURRENT_TIMESTAMP)`;
           this.db.run(sql, [messageId, reason || null, payload ? JSON.stringify(payload) : null], function (err) {
               if (err) {
                   console.error('Error inserting email DLQ:', err);
                   reject(err);
               } else {
                   resolve(this.lastID);
               }
           });
       });
   }

   async listEmailDlq({ status = null, limit = 20, offset = 0 } = {}) {
       await this.ensureEmailDlqColumns();
       const clauses = [];
       const params = [];
       if (status && String(status).toLowerCase() !== 'all') {
           clauses.push('d.status = ?');
           params.push(String(status).toLowerCase());
       }
       const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
       const sql = `
           SELECT
               d.*,
               m.to_email,
               m.subject,
               m.provider,
               m.status AS message_status
           FROM email_dlq d
           LEFT JOIN email_messages m ON m.message_id = d.message_id
           ${where}
           ORDER BY d.created_at DESC
           LIMIT ? OFFSET ?
       `;
       params.push(Math.min(100, Math.max(1, Number(limit) || 20)));
       params.push(Math.max(0, Number(offset) || 0));
       return new Promise((resolve, reject) => {
           this.db.all(sql, params, (err, rows) => {
               if (err) {
                   console.error('Error listing email DLQ:', err);
                   reject(err);
               } else {
                   resolve(rows || []);
               }
           });
       });
   }

   async getEmailDlqEntry(dlqId) {
       await this.ensureEmailDlqColumns();
       return new Promise((resolve, reject) => {
           const sql = `
               SELECT
                   d.*,
                   m.to_email,
                   m.subject,
                   m.provider,
                   m.status AS message_status
               FROM email_dlq d
               LEFT JOIN email_messages m ON m.message_id = d.message_id
               WHERE d.id = ?
           `;
           this.db.get(sql, [dlqId], (err, row) => {
               if (err) {
                   console.error('Error fetching email DLQ entry:', err);
                   reject(err);
               } else {
                   resolve(row || null);
               }
           });
       });
   }

   async countOpenEmailDlq() {
       await this.ensureEmailDlqColumns();
       return new Promise((resolve, reject) => {
           const sql = `SELECT COUNT(*) AS total FROM email_dlq WHERE status = 'open'`;
           this.db.get(sql, [], (err, row) => {
               if (err) {
                   console.error('Error counting open email DLQ rows:', err);
                   reject(err);
               } else {
                   resolve(Number(row?.total) || 0);
               }
           });
       });
   }

   async markEmailDlqReplayed(dlqId, replayError = null) {
       await this.ensureEmailDlqColumns();
       const now = new Date().toISOString();
       const status = replayError ? 'open' : 'replayed';
       return new Promise((resolve, reject) => {
           const sql = `
               UPDATE email_dlq
               SET replay_count = replay_count + 1,
                   status = ?,
                   replayed_at = ?,
                   last_replay_error = ?,
                   updated_at = ?
               WHERE id = ?
           `;
           this.db.run(sql, [status, now, replayError || null, now, dlqId], function(err) {
               if (err) {
                   console.error('Error marking email DLQ replay:', err);
                   reject(err);
               } else {
                   resolve(this.changes || 0);
               }
           });
       });
   }

   async incrementEmailMetric(metricType) {
       return new Promise((resolve, reject) => {
           const date = new Date().toISOString().slice(0, 10);
           const sqlSelect = 'SELECT total_count FROM email_metrics WHERE date = ? AND metric_type = ?';
           this.db.get(sqlSelect, [date, metricType], (err, row) => {
               if (err) {
                   console.error('Email metrics select error:', err);
                   reject(err);
                   return;
               }
               if (row) {
                   const sqlUpdate = `UPDATE email_metrics 
                       SET total_count = total_count + 1, updated_at = CURRENT_TIMESTAMP
                       WHERE date = ? AND metric_type = ?`;
                   this.db.run(sqlUpdate, [date, metricType], function (updateErr) {
                       if (updateErr) {
                           console.error('Email metrics update error:', updateErr);
                           reject(updateErr);
                       } else {
                           resolve(true);
                       }
                   });
               } else {
                   const sqlInsert = `INSERT INTO email_metrics (date, metric_type, total_count)
                       VALUES (?, ?, 1)`;
                   this.db.run(sqlInsert, [date, metricType], function (insertErr) {
                       if (insertErr) {
                           console.error('Email metrics insert error:', insertErr);
                           reject(insertErr);
                       } else {
                           resolve(true);
                       }
                   });
               }
           });
       });
   }

   async getEmailMetricCount(metricType) {
       return new Promise((resolve, reject) => {
           const date = new Date().toISOString().slice(0, 10);
           const sql = `SELECT total_count FROM email_metrics WHERE date = ? AND metric_type = ?`;
           this.db.get(sql, [date, metricType], (err, row) => {
               if (err) {
                   console.error('Email metrics fetch error:', err);
                   reject(err);
               } else {
                   resolve(row ? row.total_count : 0);
               }
           });
       });
   }

   // Comprehensive cleanup with enhanced metrics
   async cleanupOldRecords(daysToKeep = 30) {
       const retentionDays = Number(daysToKeep);
       if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) {
           throw new TypeError('daysToKeep must be a positive safe integer');
       }
       const retentionModifier = `-${retentionDays} days`;
       const tables = [
           { name: 'call_states', dateField: 'timestamp' },
           { name: 'service_health_logs', dateField: 'timestamp' },
           { name: 'call_metrics', dateField: 'timestamp' },
           { name: 'notification_metrics', dateField: 'created_at' },
           { name: 'email_provider_events', dateField: 'created_at' },
           { name: 'email_idempotency', dateField: 'created_at' },
           { name: 'gpt_tool_audit', dateField: 'created_at' },
           { name: 'gpt_tool_idempotency', dateField: 'updated_at' },
           { name: 'gpt_memory_facts', dateField: 'last_seen_at' },
           { name: 'provider_event_idempotency', dateField: 'created_at' },
           {
               name: 'outbound_call_idempotency',
               dateField: 'updated_at',
               preserveWhere: "NOT (status = 'pending' AND outcome_uncertain = 1)",
           },
           { name: 'call_script_mutation_idempotency', dateField: 'updated_at' },
           { name: 'vonage_call_mappings', dateField: 'updated_at' },
           { name: 'call_runtime_state', dateField: 'updated_at' }
       ];
       
       let totalCleaned = 0;
       const cleanupResults = {};
       
       for (const table of tables) {
           const cleaned = await new Promise((resolve, reject) => {
               const preserveClause = table.preserveWhere ? ` AND ${table.preserveWhere}` : '';
               const sql = `DELETE FROM ${table.name} 
                   WHERE ${table.dateField} < datetime('now', ?)${preserveClause}`;
               
               this.db.run(sql, [retentionModifier], function(err) {
                   if (err) {
                       reject(err);
                   } else {
                       resolve(this.changes);
                   }
               });
           });
           
           cleanupResults[table.name] = cleaned;
           totalCleaned += cleaned;
           
           if (cleaned > 0) {
               console.log(`🧹 Cleaned ${cleaned} old records from ${table.name}`);
           }
       }

       const jobsCleaned = await new Promise((resolve, reject) => {
           const sql = `
               DELETE FROM call_jobs
               WHERE status IN ('completed', 'failed')
                 AND updated_at < datetime('now', ?)
           `;
           this.db.run(sql, [retentionModifier], function(err) {
               if (err) {
                   reject(err);
               } else {
                   resolve(this.changes);
               }
           });
       });
       cleanupResults.call_jobs = jobsCleaned;
       totalCleaned += jobsCleaned;

       const callDlqCleaned = await new Promise((resolve, reject) => {
           const sql = `
               DELETE FROM call_job_dlq
               WHERE status = 'replayed'
                 AND updated_at < datetime('now', ?)
           `;
           this.db.run(sql, [retentionModifier], function(err) {
               if (err) {
                   reject(err);
               } else {
                   resolve(this.changes);
               }
           });
       });
       cleanupResults.call_job_dlq = callDlqCleaned;
       totalCleaned += callDlqCleaned;

       const emailDlqCleaned = await new Promise((resolve, reject) => {
           const sql = `
               DELETE FROM email_dlq
               WHERE status = 'replayed'
                 AND updated_at < datetime('now', ?)
           `;
           this.db.run(sql, [retentionModifier], function(err) {
               if (err) {
                   reject(err);
               } else {
                   resolve(this.changes);
               }
           });
       });
       cleanupResults.email_dlq = emailDlqCleaned;
       totalCleaned += emailDlqCleaned;
       
       // Clean up old successful webhook notifications (keep for 7 days)
       const webhooksCleaned = await new Promise((resolve, reject) => {
           const sql = `DELETE FROM webhook_notifications 
               WHERE status = 'sent' 
               AND created_at < datetime('now', ?)`;
           
           this.db.run(sql, ['-7 days'], function(err) {
               if (err) {
                   reject(err);
               } else {
                   resolve(this.changes);
               }
           });
       });
       
       cleanupResults.webhook_notifications = webhooksCleaned;
       totalCleaned += webhooksCleaned;
       
       if (webhooksCleaned > 0) {
           console.log(`🧹 Cleaned ${webhooksCleaned} old successful webhook notifications`);
       }
       
       // Clean up old user sessions (keep for 90 days)
       const sessionsCleaned = await new Promise((resolve, reject) => {
           const sql = `DELETE FROM user_sessions 
               WHERE last_activity < datetime('now', ?)`;
           
           this.db.run(sql, ['-90 days'], function(err) {
               if (err) {
                   reject(err);
               } else {
                   resolve(this.changes);
               }
           });
       });
       
       cleanupResults.user_sessions = sessionsCleaned;
       totalCleaned += sessionsCleaned;
       
       if (sessionsCleaned > 0) {
           console.log(`🧹 Cleaned ${sessionsCleaned} old user sessions`);
       }

       const memoryCleaned = await new Promise((resolve, reject) => {
           const sql = `DELETE FROM gpt_call_memory
               WHERE summary_updated_at < datetime('now', ?)`;
           this.db.run(sql, [retentionModifier], function(err) {
               if (err) {
                   reject(err);
               } else {
                   resolve(this.changes);
               }
           });
       });
       cleanupResults.gpt_call_memory = memoryCleaned;
       totalCleaned += memoryCleaned;
       
       // Log cleanup operation
       await this.logServiceHealth('database', 'cleanup_completed', {
           total_cleaned: totalCleaned,
           days_kept: retentionDays,
           breakdown: cleanupResults
       });
       
       console.log(`✅ Enhanced cleanup completed: ${totalCleaned} total records cleaned`);
       
       return {
           total_cleaned: totalCleaned,
           breakdown: cleanupResults,
           days_kept: retentionDays
       };
   }

   // Database maintenance and optimization
   async optimizeDatabase() {
       return new Promise((resolve, reject) => {
           console.log('🔧 Running database optimization...');
           
           // Run VACUUM to reclaim space and defragment
           this.db.run('VACUUM', (err) => {
               if (err) {
                   console.error('❌ Database VACUUM failed:', err);
                   reject(err);
               } else {
                   // Run ANALYZE to update query planner statistics
                   this.db.run('ANALYZE', (analyzeErr) => {
                       if (analyzeErr) {
                           console.error('❌ Database ANALYZE failed:', analyzeErr);
                           reject(analyzeErr);
                       } else {
                           console.log('✅ Database optimization completed');
                           resolve(true);
                       }
                   });
               }
           });
       });
   }

   // Get database size and performance metrics
   async getDatabaseMetrics() {
       return new Promise((resolve, reject) => {
           const fs = require('fs');
           
           // Get file size
           let fileSize = 0;
           try {
               const stats = fs.statSync(this.dbPath);
               fileSize = stats.size;
           } catch (e) {
               console.warn('Could not get database file size:', e.message);
           }
           
           // Get table counts
           const sql = `
               SELECT 
                   'calls' as table_name,
                   COUNT(*) as row_count
               FROM calls
               UNION ALL
               SELECT 'call_transcripts', COUNT(*) FROM call_transcripts
               UNION ALL
               SELECT 'transcripts', COUNT(*) FROM transcripts
               UNION ALL
               SELECT 'call_states', COUNT(*) FROM call_states
               UNION ALL
               SELECT 'webhook_notifications', COUNT(*) FROM webhook_notifications
               UNION ALL
               SELECT 'notification_metrics', COUNT(*) FROM notification_metrics
               UNION ALL
               SELECT 'service_health_logs', COUNT(*) FROM service_health_logs
               UNION ALL
               SELECT 'call_metrics', COUNT(*) FROM call_metrics
               UNION ALL
               SELECT 'user_sessions', COUNT(*) FROM user_sessions
               UNION ALL
               SELECT 'sms_messages', COUNT(*) FROM sms_messages
               UNION ALL
               SELECT 'bulk_sms_operations', COUNT(*) FROM bulk_sms_operations
           `;
           
           this.db.all(sql, [], (err, rows) => {
               if (err) {
                   reject(err);
               } else {
                   const metrics = {
                       file_size_bytes: fileSize,
                       file_size_mb: (fileSize / (1024 * 1024)).toFixed(2),
                       table_counts: {},
                       total_rows: 0
                   };
                   
                   rows.forEach(row => {
                       metrics.table_counts[row.table_name] = row.row_count;
                       metrics.total_rows += row.row_count;
                   });
                   
                   resolve(metrics);
               }
           });
       });
   }

   // Enhanced close method with cleanup
   async close() {
       if (this.db) {
           return new Promise((resolve) => {
               // Log database shutdown
               this.logServiceHealth('database', 'shutdown_initiated', {
                   timestamp: new Date().toISOString()
               }).then(() => {
                   this.db.close((err) => {
                       if (err) {
                           console.error('Error closing enhanced database:', err);
                       } else {
                           console.log('✅ Enhanced database connection closed');
                       }
                       resolve();
                   });
               }).catch(() => {
                   // If logging fails, still close the database
                   this.db.close((err) => {
                       if (err) {
                           console.error('Error closing enhanced database:', err);
                       } else {
                           console.log('✅ Enhanced database connection closed');
                       }
                       resolve();
                   });
               });
           });
       }
   }

   // Health check method
   async healthCheck() {
       return new Promise((resolve, reject) => {
           if (!this.isInitialized) {
               reject(new Error('Database not initialized'));
               return;
           }
           
           // Simple query to test database connectivity
           this.db.get('SELECT 1 as test', [], (err) => {
               if (err) {
                   reject(err);
               } else {
                   resolve({
                       status: 'healthy',
                       initialized: this.isInitialized,
                       timestamp: new Date().toISOString()
                   });
               }
           });
       });
   }
}

module.exports = EnhancedDatabase;
