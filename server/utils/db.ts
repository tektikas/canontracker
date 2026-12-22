import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { RecheckState, StaleCitation } from './recheck'
import { latestReleaseKey, previousReleaseKey } from '../../shared/utils/releases.ts'
import { detectLanguage } from '../../shared/utils/language.ts'
import { backfillFactLinks } from './fact-links-core.ts'
import { quoteAttempts, quoteHits } from './quote.ts'
import { defaultDocumentType, isDocumentType, isWorkState, roleOfType, workStateFor, type LibraryType, type WorkState } from '../../shared/utils/document-type.ts'

// Bump when the schema changes; a mismatched local demo DB is rebuilt (it holds demo data only).
export const SCHEMA_VERSION = 17

const SCHEMA = `
-- Accounts. A studio is the company workspace; memberships carry the role (owner | admin | editor | viewer) for all its projects.
create table if not exists users (
  id text primary key, email text not null unique, name text not null, password_hash text not null,
  last_project_id text, created_at text not null
);
-- E-mail confirmation links (server/utils/mail.ts): only the sha256 of the token is kept; single use (used_at), 48 h (expires_at).
-- email is the address the link was sent to; it only counts while it is still the account address.
create table if not exists email_tokens (
  id text primary key, user_id text not null references users(id), email text not null, token_hash text not null unique,
  created_at text not null, expires_at text not null, used_at text
);
create index if not exists email_tokens_user on email_tokens (user_id, created_at);
-- Password reset links (server/utils/password-reset.ts): only the sha256 of the token is kept; single use (used_at), 1 h
-- (expires_at), invalidated by a newer request or any password change (revoked_at). email is the address the link was sent to;
-- it only counts while it is still the account address.
create table if not exists password_resets (
  id text primary key, user_id text not null references users(id), email text not null, token_hash text not null unique,
  created_at text not null, expires_at text not null, used_at text, revoked_at text
);
create index if not exists password_resets_user on password_resets (user_id, created_at);
create table if not exists studios (id text primary key, name text not null, created_by text not null, created_at text not null);
create table if not exists memberships (
  studio_id text not null references studios(id), user_id text not null references users(id), role text not null,
  created_at text not null, primary key (studio_id, user_id)
);
-- Invite by link. The token is the link; it works once, until it expires or is revoked.
create table if not exists invites (
  id text primary key, studio_id text not null references studios(id), token text not null unique, role text not null,
  created_by text not null, created_at text not null, expires_at text not null,
  accepted_by text, accepted_at text, revoked_at text
);
-- medium: game | prose | screen (decides the entity wiki's extra fields). art_style goes into every image prompt.
create table if not exists projects (
  id text primary key, studio_id text not null references studios(id), name text not null, created_at text not null,
  medium text not null default 'game', art_style text not null default '',
  severity_defaults text not null default '{}'
);

-- Per-user API tokens for the MCP endpoint. Only the sha256 of the secret is stored; one project each; role is the user's live role.
create table if not exists api_tokens (
  id text primary key, user_id text not null references users(id), project_id text not null references projects(id), name text not null,
  token_hash text not null unique, prefix text not null, created_at text not null, last_used_at text, revoked_at text
);

-- Read-only share links to a project's story bible. Only the sha256 of the link token is stored. options: the bible's
-- scope, sections and images (JSON, see shared/utils/bible.ts). expires_at null = never. open_count/last_opened_at: link use.
create table if not exists share_links (
  id text primary key, project_id text not null references projects(id), name text not null, token_hash text not null unique,
  prefix text not null, options text not null, created_by text not null, created_at text not null, expires_at text,
  revoked_at text, revoked_by text, last_opened_at text, open_count integer not null default 0
);

-- Content. Every row belongs to one project; routes only ever read and write the caller's current project.
-- origin: import (an uploaded file) | written (written in the app; each save is a new read-only version). created_by: who saved it.
-- One row per version. filename: the document's key, shared by its versions and unique per document in the project. name: the
-- file's own name; an upload is the next version of the document with that name in the folder it lands in (see importer.ts).
create table if not exists documents (
  id text primary key, title text not null, filename text not null, name text not null, kind text not null,
  sha256 text not null, version integer not null, content text not null, imported_at text not null,
  project_id text not null references projects(id), origin text not null default 'import', created_by text, folder_id text
);
-- Not unique: a document reverted to an earlier draft holds that draft's text (and hash) again, as its next version.
create index if not exists documents_sha on documents(project_id, sha256);
-- Library organisation. Editorial labels on a document (by filename, so every version shares them); never part of its text
-- or hash. title, kind and folder_id live on every version row of a filename and change together; a new version inherits them.
-- Folders nest at most two levels (a folder's parent has no parent). color: a design-token name (accent | good | warn | bad | pencil).
create table if not exists folders (
  id text primary key, name text not null, parent_id text, created_by text not null, created_at text not null, project_id text not null
);
create table if not exists tags (
  id text primary key, name text not null, color text not null, created_by text not null, created_at text not null, project_id text not null
);
create table if not exists document_tags (project_id text not null, filename text not null, tag_id text not null, primary key (project_id, filename, tag_id));
-- Unsaved writing, private to its author. filename: the written document it edits (null for a new one). Saving turns it into
-- a document version and deletes the draft.
create table if not exists drafts (
  id text primary key, filename text, title text not null default '', kind text not null default 'scene', content text not null default '',
  user_id text not null, created_at text not null, updated_at text not null, project_id text not null, base_document_id text
);
-- Editorial notes pinned to a passage. Never canon, never used by conflicts or impact. status: open | ready | done.
create table if not exists notes (
  id text primary key, document_id text not null, passage_id text not null, quote text not null, body text not null, status text not null,
  created_by text not null, created_at text not null, updated_by text, updated_at text not null, project_id text not null
);
-- Re-review tasks: one per scene in an applied change's impact manifest. status: open | in_progress | done | wont_fix | not_needed
-- (not_needed is set only by reverting the change). path, evidence_ids and rationale are copied from the manifest. Editorial; never canon.
create table if not exists tasks (
  id text primary key, change_id text not null, document_id text not null, passage_id text, status text not null,
  assignee_id text, due_date text, comment text not null default '', path text not null, evidence_ids text not null,
  rationale text not null, hop_count integer not null, created_at text not null, updated_by text, updated_at text not null, project_id text not null
);
-- start_ms/end_ms/speaker: only on a recording's transcript (one passage per transcribed turn; times from the audio start).
create table if not exists passages (
  id text primary key, document_id text not null references documents(id), ordinal integer not null,
  start_line integer not null, end_line integer not null, text text not null, project_id text not null,
  start_ms integer, end_ms integer, speaker text
);
-- A recording's transcript version (documents.origin = 'recording'): the audio it was transcribed from (stored once per sha256 in
-- .data/recordings/<project>/, served only through the project guard), how, and the script document it is compared with
-- (script_key = documents.filename; the same on every version of the recording). A new transcription is a new version.
create table if not exists recordings (
  document_id text primary key, audio_sha256 text not null, bytes integer not null, duration_ms integer not null, original_name text not null,
  model_id text not null, mode text not null, session_ids text not null default '[]', script_key text,
  created_by text not null, created_at text not null, project_id text not null
);
-- candidates and canon share this table; status: pending | canon | rejected | superseded
-- origin: model:<prompt> (extracted) | human (a person added it from a passage they selected; created_by) | change:<id> | revert:<id>
-- | translation (a person confirmed the AI's wording in the project's language; supersedes the old version, same evidence)
-- | entity:<entity_proposals id> (Create entity from a document sent it to Review, server/utils/entity-proposals.ts)
create table if not exists facts (
  id text primary key, kind text not null, subject text not null, predicate text not null, object text, value text,
  statement text not null, t_from integer, t_to integer, time_label text, precision text,
  status text not null, confidence real, origin text not null, model_id text, version integer not null default 1,
  supersedes_id text, created_at text not null, decided_at text, rationale text, decided_by text, project_id text not null,
  created_by text, -- set when a person authored it by hand
  proposed_by_token text, proposed_by_user text -- set when an agent proposed it over MCP
);
-- checked_version: a canon citation whose quote is gone from a newer version of its source, and that a person chose to keep
-- as it is: the source version they checked it against. A later version asks again. (server/utils/recheck.ts)
-- repinned_to (c181): a canon citation whose quote the next version still holds exactly once is re-pinned there: a NEW evidence row
-- on that version, this old row stays (so its quote still opens the revision it came from) and names it here. A row with
-- repinned_to null is a fact's current citation; the others are its history. (server/utils/recheck.ts)
create table if not exists evidence (
  id text primary key, fact_id text not null references facts(id), document_id text not null,
  passage_id text, quote text not null, verified integer not null, support text not null default 'states', project_id text not null,
  checked_version integer, repinned_to text
);
-- origin: rule (deterministic code) | model (model-suggested, labeled as such)
-- severity: hard (breaks canon) | soft (worth a look); set from the rule's default, a person can change it (audited)
-- status: open | confirmed | false_positive | uncertain | resolved_by_merge (merge_audit_id = the entity.merged event)
--   | resolved_by_timeline (a timeline assignment put the two facts where neither sees the other: server/utils/timelines.ts)
create table if not exists conflicts (
  id text primary key, left_fact_id text not null, right_fact_id text not null, rule text not null, origin text not null,
  model_id text, rationale text not null, confidence real not null, status text not null, pair_hash text not null unique,
  created_at text not null, decided_at text, decision_rationale text, decided_by text, merge_audit_id text, project_id text not null,
  severity text not null default 'soft'
);
-- status: ready_for_review | applied | rejected | reverted
-- impact_stale: set (JSON: the merge that outdated it) when a merge changed the impact; accept needs a fresh analysis first.
create table if not exists changes (
  id text primary key, target_fact_id text not null, before_statement text not null, proposed_statement text not null,
  rationale text not null, status text not null, impact text, impact_stale text, new_fact_id text, reverted_fact_id text,
  created_at text not null, decided_at text, decision_rationale text, reverted_at text, revert_rationale text,
  decided_by text, reverted_by text, project_id text not null
);
-- Published-canon "from here on" overrides (server/utils/published.ts): the published fact stays canon untouched, and a new
-- canon fact starts from a story time, a timeline or a document on. The linked pair never reports as a conflict of each other.
create table if not exists fact_overrides (
  id text primary key, published_fact_id text not null references facts(id), new_fact_id text not null references facts(id),
  change_id text not null references changes(id), start_kind text not null, start_value text not null,
  explanation text, decided_by text not null, created_at text not null, ended_at text, project_id text not null
);
create index if not exists fact_overrides_project on fact_overrides (project_id, ended_at);
-- Entity wiki pages. Editorial metadata only (summary, aliases, fields, notes, portrait): never canon, never used by
-- conflicts or impact. origin: canon (filed automatically for a name in accepted canon) | manual.
-- analysis_name: the one name analysis (facts, conflicts, impact, merges) knows this entity by. Set once — when canon files
-- the page, or when a renamed or merged page first needs it — and never changed by renames, alias edits or usage counts.
-- Null on a hand-made page nothing has pinned yet; its title stands in until then.
create table if not exists entities (
  id text primary key, name text not null, analysis_name text, kind text not null, summary text not null default '', aliases text not null default '[]',
  fields text not null default '{}', notes text not null default '', portrait_type text, portrait_at text, origin text not null,
  created_at text not null, created_by text, updated_at text not null, updated_by text, project_id text not null
);
-- The project's entity types (seeded per project by seedEntityTypes; see shared/utils/entities.ts). key: what entities.kind
-- stores, fixed at creation. one/many: labels; color: a design-token name; icon: an Icon.vue name; position: display order.
-- A new table only, so an existing database gains it in place (create if not exists) without a version bump.
create table if not exists entity_types (
  project_id text not null, key text not null, one text not null, many text not null, color text not null, icon text not null,
  position integer not null, created_at text not null, primary key (project_id, key)
);
-- An entity's or document's image history: generated (Muse Image) and uploaded images together. Editorial, never canon.
-- target_type: entity (portrait) | document (cover). applied_at is set on the one image currently used as the target's
-- portrait or cover; the bytes live next to portraits. source: generated | upload. An upload has no prompt, style or model
-- (empty strings) and keeps its original file name. caption: the team's own words about the picture.
create table if not exists images (
  id text primary key, target_type text not null, target_id text not null, prompt text not null, style text not null,
  model_id text not null, mime text not null, bytes integer not null, created_at text not null, created_by text not null,
  applied_at text, project_id text not null, source text not null default 'generated', caption text not null default '', filename text
);
-- Identity decisions from merges: a name that was merged away maps to the kept entity's analysis_name (renaming or deleting
-- the page later doesn't change it; merging the kept entity on moves the row along). Applied when a later candidate naming it
-- is accepted. Only merges write here; hand-typed aliases and titles never feed analysis.
create table if not exists entity_merges (
  name_norm text not null, name text not null, canonical text not null, audit_id text not null, merged_at text not null,
  merged_by text not null, project_id text not null, primary key (project_id, name_norm)
);
create table if not exists audit_events (
  id text primary key, event_type text not null, target_type text not null, target_id text not null,
  actor text not null, detail text not null, created_at text not null, project_id text not null
);
-- One row per model call: what was asked, with which sources, how it went. input is the fact list an answer or rule check
-- was given (canon the project can already read), so the trace shows what the model saw. No system prompts, keys or full documents.
create table if not exists model_calls (
  id text primary key, purpose text not null, model_id text not null, prompt_version text not null,
  target_type text not null, target_id text not null, input_refs text not null, input text, status text not null,
  latency_ms integer not null, output_summary text, error text, created_at text not null, project_id text not null
);
-- The AI critic's opinions on pending candidates (server/utils/critic.ts): advice a person reads, never a decision; nothing
-- here changes a fact. One row per opinion, the newest per fact counts. verdict: keep | reject | needs_edit; reason: see
-- shared/utils/review.ts; duplicate_of: a canon fact the Critic was shown; suggestion: JSON {statement, subject, predicate, object,
-- time} for needs_edit (no quote: the quote stays the verified one). seen: the candidate's fingerprint when the Critic read it, so
-- an opinion on an older form of the candidate shows as such; canon_seen: a hash of the canon that could repeat it then, same subject and object (a keep stops
-- counting once that canon changes). A new table only, so an existing database gains it in place.
create table if not exists critic_opinions (
  id text primary key, fact_id text not null, verdict text not null, reason text not null, duplicate_of text, explanation text not null,
  suggestion text, seen text not null, canon_seen text not null default '', model_id text not null, prompt_version text not null, created_at text not null, project_id text not null
);
-- Research notes: a real-world question answered from outside sources and deterministic calculators (server/utils/research.ts).
-- Never canon. verdict: established | speculative | contradicts | unknown. claims, sources, calculations, searches: JSON (see
-- ResearchNote). recorded = 1: replayed from the probe fixture, not a live run. conversation_id: the conversation it was asked
-- in (null: asked on /research). document_id: the read-only basis document made the first time the note is promoted (facts
-- cite it like any source). pin_*: the story passage the note is pinned to, like a note.
create table if not exists research_notes (
  id text primary key, question text not null, answer text not null, verdict text not null, why text not null default '',
  claims text not null default '[]', sources text not null default '[]', calculations text not null default '[]', searches text not null default '[]',
  model_id text not null, prompt_version text not null, recorded integer not null default 0, conversation_id text, created_by text not null,
  created_at text not null, document_id text, pin_document_id text, pin_passage_id text, pin_quote text, pinned_by text, pinned_at text,
  project_id text not null
);
create index if not exists research_notes_project on research_notes(project_id);
create table if not exists eval_runs (
  id text primary key, dataset text not null, model_id text not null, results text not null, created_at text not null, project_id text not null
);
-- Ask: team conversations. Every member of the project reads every conversation and may post in any (viewers too: they can
-- ask). mode: the mode the last message used (the switch's default). Titles start as the first question and are editable.
-- A new table only, so an existing database gains it in place (create if not exists) without a version bump.
create table if not exists conversations (
  id text primary key, title text not null, mode text not null, created_by text not null, created_at text not null,
  updated_by text not null, updated_at text not null, project_id text not null
);
-- One row per message. role: user | assistant. author_id: who wrote it (a user message) or whose question it answers (an
-- assistant message). mode: canon | research. text: plain text (search, history). parts: JSON, see server/utils/conversations.ts
-- (text, a canon answer with fact ids, a research answer with note ids, a follow-up question, an error). context: the chips the
-- author attached (resolved on the server). reply_to: the user message an answer answers, or the follow-up a reply continues.
create table if not exists messages (
  id text primary key, conversation_id text not null, role text not null, author_id text not null, mode text not null,
  text text not null, parts text not null, context text not null default '[]', reply_to text, created_at text not null, project_id text not null
);
-- Continuity checks (server/utils/continuity.ts): a text checked against accepted canon by the agent, and its grounded report.
-- source: draft (the writer's private draft: only its author reads the run) | passage (a selection in an imported document;
-- document_id/passage_id) | text (typed or pasted in Ask). report: JSON {summary, findings, checks, dropped} ('null' until done; a failed run keeps it); every finding's
-- facts and every check were re-read from canon here, never taken from the model. Nothing else is stored: candidates exist
-- only if a person sends a finding to review (facts.origin = continuity:<id>). A new table only (no version bump).
create table if not exists continuity_runs (
  id text primary key, source text not null, document_id text, passage_id text, text text not null, report text not null,
  model_id text not null, prompt_version text not null, created_by text not null, created_at text not null, project_id text not null
);
-- Background extraction of a document version (server/utils/extractions.ts): queued → reading → critic → done | failed. Only
-- versions uploaded with background extraction (or retried) have a row; created/unverified/skipped once done, error once failed.
-- A new table only (no version bump). Rows left unfinished by an earlier process are marked failed when the database opens.
create table if not exists extractions (
  document_id text primary key, project_id text not null, status text not null, queued_at text not null, started_at text, ended_at text,
  created integer, unverified integer, skipped integer, error text
);
create index if not exists extractions_project on extractions(project_id);
-- Site settings (server/utils/settings.ts): what a site admin (NUXT_SITE_ADMINS) set on /admin/settings: models, system prompt
-- overrides, prices, plan values. Not per studio or project. value: JSON. A key without a row uses the code's default.
-- site_settings_log is append-only, like audit_events: every save, reset or restore with who, when and the old and new stored
-- value (JSON; null = the code default). New tables only (no version bump).
create table if not exists site_settings (key text primary key, value text not null, updated_by text not null, updated_at text not null);
create table if not exists site_settings_log (
  id text primary key, key text not null, action text not null, old_value text, new_value text,
  actor_id text not null, actor_email text not null, created_at text not null
);
-- Billing (server/utils/billing.ts), per studio. One row per Stripe subscription, kept as Stripe last said it was (webhooks
-- re-read the subscription from Stripe, so the order events arrive in doesn't matter). A studio's plan is its newest row whose
-- status still gives access; none = Free. current_period_start is when the included model allowance starts again.
-- The model catalog (server/utils/model-catalog.ts): the last good GET {base}/models answer per AI connection (id = "<connection>
-- <base url>"), parsed (models: JSON, prices per 1M tokens / image / audio minute), with when it was fetched; a failed refresh keeps
-- it and records error + error_at. Not project data: never copied, never reset.
create table if not exists model_catalogs (
  id text primary key, connection text not null, base_url text not null, models text not null default '[]',
  fetched_at text, checked_at text, error text, error_at text
);
create table if not exists subscriptions (
  id text primary key, studio_id text not null references studios(id), customer_id text not null, plan text not null,
  status text not null, price_id text, current_period_start text, current_period_end text,
  cancel_at_period_end integer not null default 0, canceled_at text, ended_at text, created_at text not null, updated_at text not null
);
create index if not exists subscriptions_studio on subscriptions(studio_id, updated_at);
-- Plans CanonTracker provides without Stripe (server/utils/plan-grants.ts): an operator's admin token grants a studio Individual
-- or Team through the ops API/MCP (internal studios, beta testers). Never a Stripe object and never written by the webhook, so
-- neither side can change the other. ends_at null = open-ended; ended_at = when it stopped early (ended by an operator, replaced
-- by a new grant) or, for one that ran out before a new grant, its ends_at. At most one row per studio without ended_at.
-- granted_by / ended_by: the admin token's actor. A new table only (no version bump).
create table if not exists plan_grants (
  id text primary key, studio_id text not null references studios(id), plan text not null, reason text not null,
  granted_by text not null, via text not null, starts_at text not null, ends_at text, ended_at text, ended_by text, end_reason text,
  created_at text not null
);
create unique index if not exists plan_grants_open on plan_grants(studio_id) where ended_at is null;
-- Team add-on lines of PAID Stripe invoices (c167, server/utils/billing.ts recordInvoice; the limit rule is wallet.ts addonExtra):
-- one row per invoice line whose price is a 2x or 5x add-on price, written once (line_id) from a re-read of the invoice (the
-- webhook's, or the click's re-read of the subscription after its change), never changed or deleted. level from the price's
-- lookup key or product (never the amount); period_start/end = the line's period (ISO); proration = Stripe made it for a change;
-- sign = -1 for a credit (unused time of the old level), 0 for a 0-cent line (adds nothing), else 1; amount in cents as billed.
-- Lines are first stored from a paid invoice; whether they count NOW is the invoice's latest addon_invoice_states row.
create table if not exists addon_lines (
  line_id text primary key, invoice_id text not null, studio_id text not null references studios(id), subscription_id text not null,
  level integer not null, price_id text, period_start text not null, period_end text not null, proration integer not null,
  sign integer not null, amount integer not null, currency text, created_at text not null
);
create index if not exists addon_lines_sub on addon_lines(subscription_id, period_start);
create index if not exists addon_lines_invoice on addon_lines(invoice_id);
-- Whether an invoice with add-on lines is paid, as Stripe said at each re-read where that changed (c167 r2): append-only, the row
-- with the highest seq wins. paid = 0 after a payment was unapplied (the invoice reopened), voided or marked uncollectible: its
-- lines stop counting; a later paid re-read appends paid = 1 and they count again, once (the lines themselves are never rewritten).
create table if not exists addon_invoice_states (
  seq integer primary key, invoice_id text not null, paid integer not null, status text, at text not null
);
create index if not exists addon_invoice_states_inv on addon_invoice_states(invoice_id, seq);
-- Credit notes on add-on lines (c167 r2): one row per credit note line and state (issued: voided = 0; void: voided = 1), written
-- once from a re-read of the credit note, never changed or deleted. A line's credited cents = the issued rows of credit note lines
-- that have no void row; its share of a period shrinks by credited ÷ its amount (wallet.ts addonMultiplier).
create table if not exists addon_credits (
  credit_note_line_id text not null, voided integer not null, credit_note_id text not null, line_id text not null,
  invoice_id text not null, amount integer not null, at text not null, primary key (credit_note_line_id, voided)
);
create index if not exists addon_credits_line on addon_credits(line_id);
-- Clicks on the Team add-on (c167, billing.ts changeAddon): the page's request_id, claimed before anything else, so a known id
-- (a retry, a replay) answers the current state and calls nothing. outcome: pending, then changed | unchanged | refused:<code>
-- | failed:<code>.
create table if not exists addon_requests (
  request_id text primary key, studio_id text not null references studios(id), user_id text not null, target integer,
  outcome text not null, created_at text not null, finished_at text
);
-- Stripe webhook events already handled (id = Stripe's event id): a repeat delivery is acknowledged and skipped.
create table if not exists stripe_events (id text primary key, type text not null, created integer not null, received_at text not null, result text not null);
-- The AI wallet (server/utils/wallet.ts), per studio. Append-only, like audit_events: balance = sum. amount_usd is signed, in
-- credit dollars, except allowance_spend (cost dollars of the period in period_start). cost_usd: the model cost a spend covers.
-- ref: the Stripe Checkout session of a top-up, the e-mail hash of a trial (unique per kind, so neither is credited twice).
create table if not exists wallet_entries (
  id text primary key, studio_id text not null references studios(id), kind text not null, amount_usd real not null, cost_usd real,
  period_start text, model_call_id text, user_id text, ref text, note text, actor_id text, actor_email text, created_at text not null
);
create index if not exists wallet_studio on wallet_entries(studio_id, kind, period_start);
create unique index if not exists wallet_ref on wallet_entries(kind, ref) where ref is not null;
-- One free trial per verified e-mail address ever: sha256 of the normalised address (emailHash), never the address itself.
create table if not exists trial_claims (email_hash text primary key, studio_id text not null, user_id text not null, created_at text not null);
-- The waitlist (server/utils/waitlist.ts): people who left their e-mail while sign-up is closed (NUXT_SIGNUP_OPEN=false). One row
-- per mailbox (normaliseEmail: lower case, no +tag, Gmail dots): a repeat keeps the first address and created_at, fills a blank
-- name or studio, bumps last_seen_at and requests. mailed_at: the last confirmation mail (one per mailbox per 10 min). No
-- project: never audited, never copied for guests.
create table if not exists waitlist (
  id text primary key, email text not null, mailbox text not null unique, name text, studio text, source text,
  created_at text not null, last_seen_at text not null, requests integer not null default 1, mailed_at text
);
-- Admin invites (server/utils/admin-users.ts): an operator invites an e-mail as a new user through the ops API/MCP, even while
-- sign-up is closed. studio_id null = the person gets a new studio named new_studio_name and owns it. Only the sha256 of the link
-- token is kept; single use (accepted_at), 7 days (expires_at), revocable; a resend replaces token_hash and expires_at.
-- created_by is the admin token's actor (a NUXT_ADMIN_TOKENS name or "admin token"), not a user id.
create table if not exists user_invites (
  id text primary key, email text not null, name text, studio_id text references studios(id), new_studio_name text, role text not null,
  token_hash text not null unique, created_by text not null, created_at text not null, expires_at text not null,
  mailed_at text, accepted_at text, accepted_by text, revoked_at text
);
create index if not exists user_invites_email on user_invites(email, created_at);
-- What operators did through the ops surface, and invite acceptances. Append-only like audit_events: nothing updates or deletes it.
-- via: api | mcp | web. detail: JSON (studio id/name, role, mail result sent|failed|none); never a token or link.
create table if not exists admin_audit (
  id text primary key, at text not null, actor text not null, via text not null, ip text, action text not null, target_email text,
  detail text not null default '{}'
);
create index if not exists admin_audit_email on admin_audit(target_email, at);
-- Review re-runs (server/utils/rerun-review.ts): a project's open candidates closed at once, then extraction again over the latest
-- version of every document in the background. One row per run: who started it (a person: started_by = user id; an operator's
-- admin token: started_by null, started_by_name = the token's name, via api | mcp), status running | done | stopped (the AI
-- wallet or the studio's key refused: error, error_code) | failed (a restart or an error), how many candidates it closed.
-- One row per document key (documents.filename) and run: waiting | reading | done | failed, the version read and what it gave.
-- Per-run counts are summed from the document rows. New tables only (no version bump); running runs fail at the next open.
create table if not exists review_reruns (
  id text primary key, project_id text not null, status text not null, started_by text, started_by_name text not null, via text not null,
  started_at text not null, resumed_at text, ended_at text, closed integer not null default 0, error text, error_code text
);
create index if not exists review_reruns_project on review_reruns(project_id, started_at);
create table if not exists review_rerun_docs (
  run_id text not null, document_key text not null, project_id text not null, status text not null, document_id text, version integer,
  created integer not null default 0, merged integer not null default 0, conflicts integer not null default 0, conflict_fact_ids text not null default '[]',
  error text, primary key (run_id, document_key)
);
create index if not exists conversations_project on conversations(project_id, updated_at);
create index if not exists messages_conversation on messages(conversation_id);
-- Timelines (server/utils/timelines.ts): branches of the story. Every project has an implicit main timeline (id 'main', no row);
-- a row is a branch: its parent (null = main), its branch point on the parent (branch_t: story minutes of branch_label's start,
-- branch_label "D<day>" or "D<day> HH:MM"; a day-only point is the whole day), optionally the document/passage that is the
-- branch point. A branch sees its ancestors' facts up to the branch point. A new table only (no version bump).
create table if not exists timelines (
  id text primary key, name text not null, parent_id text, branch_t integer not null, branch_label text not null,
  branch_document_id text, branch_passage_id text, created_by text not null, created_at text not null, project_id text not null
);
create index if not exists timelines_project on timelines(project_id);
-- Create entity from a document (c169, server/utils/entity-proposals.ts): the AI's proposal of one wiki page read from one
-- document version. Nothing in facts until a person (or a propose token) sends it to Review (status proposed → applied |
-- dismissed). facts: JSON, only the facts whose quote was found word for word in that version (verified: how many; dropped:
-- quotes not found; off_topic: facts naming neither the entity nor an alias). target (new | match) and target_name: what apply
-- chose; type and aliases are the person's choice from then on. page_applied_at / page_entity_id: the page the first accepted
-- candidate filed or updated (type and aliases applied once, editorial). A new table only (no version bump).
create table if not exists entity_proposals (
  id text primary key, project_id text not null, document_id text not null, version integer not null, created_by text not null,
  name text not null, type text not null, aliases text not null default '[]', summary text, facts text not null default '[]',
  verified integer not null default 0, dropped integer not null default 0, off_topic integer not null default 0,
  match_entity_id text, status text not null, model_call_id text, created_at text not null,
  target text, target_name text, applied_at text, applied_by text, created integer, dismissed_at text, dismissed_by text,
  page_applied_at text, page_entity_id text,
  target_entity_id text, -- the page the person chose at apply (match); null = the proposed name's own page
  error text, error_code text -- status failed (a background run, MCP): the member wording (plainOf) and a wallet code
);
create index if not exists entity_proposals_project on entity_proposals(project_id, created_at);
-- Entity generation (c182, server/utils/entity-generation.ts): one run of "Create entity" on one document version. The
-- instruction a person (or an agent) typed is stored with what it produced, so the baseline can re-run it. mode: names (box
-- empty: a tick-list), scoped (box filled: only the names it asks for), update (box filled, "edit X from this": new / changed /
-- conflicting against the entity's facts). status: reading (the names step) -> offered (names to tick, or a same-person question
-- to answer) -> extracting -> done | failed. names: the names offered (JSON: name, aliases, type, unnamed, quote, match,
-- question); dropped_names: names the AI gave that the text or the instruction's scope didn't hold. ticked / answers: what the
-- caller chose. results: per entity the page (existing, made, or a name-only stub), the pending candidates made (origin
-- entity-run:<id>) with their class, what was merged or skipped and what was dropped and why. scope_question: an instruction's
-- name that fits more than one offered name ("Update Thomas"), answered by ticking. created_by / token_id started the run,
-- completed_by / completed_token_id sent the ticked names (web or MCP). A new table (no version bump).
create table if not exists entity_runs (
  id text primary key, project_id text not null, document_id text not null, version integer not null,
  instruction text, mode text not null, status text not null,
  names text not null default '[]', dropped_names text not null default '[]', scope_question text, ticked text, answers text, results text not null default '[]',
  model_id text, prompt_versions text not null default '{}', names_call_id text,
  created_by text not null, token_id text, completed_by text, completed_token_id text, created_at text not null, updated_at text not null,
  error text, error_code text
);
create index if not exists entity_runs_project on entity_runs(project_id, created_at);
-- Which entities a fact belongs to (v1.1.0 contract: role subject | object | speaker | participant). c184 owns this table and
-- its backfill; c182 writes links through linkFact (server/utils/fact-entities.ts) for the candidates entity generation makes.
create table if not exists fact_entities (
  fact_id text not null, entity_id text not null, role text not null, project_id text not null,
  primary key (fact_id, entity_id, role)
);
create index if not exists fact_entities_entity on fact_entities(project_id, entity_id);
-- "Not the same": a person's answer to a possible-duplicate suggestion (shared/utils/duplicates.ts), keyed by both candidates'
-- statement identity (importer.ts identityKeys[0], sorted) so it survives a re-run that makes the same candidates again.
create table if not exists duplicate_dismissals (
  project_id text not null, key text not null, a_identity text not null, b_identity text not null, created_by text, created_at text not null,
  primary key (project_id, key)
);
create index if not exists facts_project on facts(project_id, status);
create index if not exists evidence_fact on evidence(fact_id);
create index if not exists passages_document on passages(document_id);
create index if not exists entities_project on entities(project_id);
create index if not exists images_target on images(project_id, target_type, target_id);
create index if not exists audit_project on audit_events(project_id);
create index if not exists memberships_user on memberships(user_id);
create index if not exists notes_project on notes(project_id, status);
create index if not exists tasks_project on tasks(project_id, status);
create index if not exists tasks_change on tasks(change_id);
create index if not exists critic_fact on critic_opinions(project_id, fact_id);
`

let db: DatabaseSync | undefined
let checkpointer: Worker | undefined
// 0 idle, 1 the checkpointer is running, 2 a bulk write is running: the two never overlap.
const checkpointLock = new Int32Array(new SharedArrayBuffer(4))
// A large write (the guest demo's copy, megabytes in one commit) waits for a running checkpoint instead of stalling inside its
// commit, and no checkpoint starts during it. Waiting is async, so other requests run meanwhile.
export async function bulkWrite<T>(fn: () => T): Promise<T> {
  while (Atomics.compareExchange(checkpointLock, 0, 0, 2) !== 0) await new Promise(r => setTimeout(r, 5))
  try {
    return fn()
  } finally {
    Atomics.store(checkpointLock, 0, 0)
  }
}

const DB_FILE = '.data/storybible.db'
// The oldest version migrated in place (migrate12…migrate16); SCHEMA_VERSION opens as it is.
const OLDEST_MIGRATED = 12

// A database this build must not touch: a newer build's (an older image rolled back onto a migrated volume), a version no
// migration exists for, or a non-empty file without a version. Nothing is written to it; /api/health answers 503 DB_REFUSED.
export class DbRefused extends Error {
  readonly code = 'DB_REFUSED'
  readonly schema: number // the version found in the file
  constructor(schema: number, detail: string) { // no parameter property: scripts load this file with Node's type stripping
    super(`${DB_FILE}: ${detail}`)
    this.name = 'DbRefused'
    this.schema = schema
  }
}
// Kept for the life of the process: every later useDb() throws the same refusal instead of trying again (which could write).
let refused: DbRefused | undefined

// Looks at the file read-only before anything else opens it (no journal mode, no checkpointer, no schema, no checkpoint on close).
// The schema is created only in a verifiably empty database: version 0 and nothing in sqlite_master. A missing file is empty.
function guardSchema() {
  if (!existsSync(DB_FILE)) return
  const probe = new DatabaseSync(DB_FILE, { readOnly: true, timeout: 5000 })
  let version: number, entries: number
  try {
    version = schemaVersion(probe)
    entries = (probe.prepare('select count(*) n from sqlite_master').get() as { n: number }).n
  } finally {
    probe.close()
  }
  if (version >= OLDEST_MIGRATED && version < SCHEMA_VERSION) {
    const held = retiredKeyRows(DB_FILE)
    if (!held) return
    refused = new DbRefused(version, `schema version ${version} holds ${held}. Version ${SCHEMA_VERSION} drops the retired AI key columns, which would lose that data. Nothing was changed; clear it before upgrading.`)
    console.error(`[db] REFUSED ${refused.message}`)
    throw refused
  }
  if (version === SCHEMA_VERSION) return
  if (version === 0 && entries === 0) return
  const supports = `this build supports ${OLDEST_MIGRATED}–${SCHEMA_VERSION} (or an empty database). Nothing was changed.`
  refused = new DbRefused(version, version > SCHEMA_VERSION
    ? `schema version ${version}, ${supports} An older image on a newer volume? Deploy the newer image or restore a backup.`
    : version === 0
      ? `schema version 0 with ${entries} existing schema entr${entries === 1 ? 'y' : 'ies'}, ${supports} Not a CanonTracker database? Use an empty volume or restore a backup.`
      : `schema version ${version}, ${supports} No migration exists from it: restore a backup or start on an empty volume.`)
  console.error(`[db] REFUSED ${refused.message}`)
  throw refused
}

// Columns added in place, no version bump: useDb() adds every one a database lacks when it opens. Exported so a fixture built
// from SCHEMA gets the real data shape too (scripts/unmerge-edges.mjs reads it like SCHEMA). drafts.base_document_id (the version
// an edit draft started from; null on older drafts = unknown); model_calls.step/tool/tokens/effort (an agent run's step index, the
// tool a row ran, tokens the model used, its effort level); projects.research_profile (JSON, see shared/utils/research.ts);
// critic_opinions.canon_seen (for a table from before it). passages.start_ms/end_ms/speaker (recording transcripts); null on every
// text document.
export const ADD_COLUMNS = [['drafts', 'base_document_id', 'text'], ['model_calls', 'step', 'integer'], ['model_calls', 'tool', 'text'],
  ['model_calls', 'tokens', 'integer'], ['model_calls', 'effort', 'text'], ['projects', 'research_profile', `text not null default '{}'`],
  ['model_calls', 'answered_model', 'text'], // provider response.model; old rows and replays stay null
  ['critic_opinions', 'canon_seen', `text not null default ''`], ['passages', 'start_ms', 'integer'], ['passages', 'end_ms', 'integer'], ['passages', 'speaker', 'text'],
  // api_tokens.level: propose (reads, proposals, model runs) or full (acts as its owner); tokens from before it are propose.
  // *_token: the API token a decision was made through (null = in the web app), shown as "via agent <name>".
  ['api_tokens', 'level', `text not null default 'propose'`], ['facts', 'decided_token', 'text'], ['conflicts', 'decided_token', 'text'],
  ['changes', 'decided_token', 'text'], ['changes', 'reverted_token', 'text'],
  // facts.subject_type/object_type: what extraction said each name is (NAME_TYPES in model.ts); null = not said (Add fact, MCP, older runs).
  ['facts', 'subject_type', 'text'], ['facts', 'object_type', 'text'],
  // documents.kind_source: who set the kind (person | manuscript | ai | name, see importer.ts); null on older rows = guessed from the name.
  ['documents', 'kind_source', 'text'],
  // documents.archived_at/archived_by: hidden from the Library, reading order and book exports (set on every version row of a
  // document); null = not archived. Canon citing an archived document stays canon.
  ['documents', 'archived_at', 'text'], ['documents', 'archived_by', 'text'],
  // users.guest: 1 = a "Try the demo" account (server/api/auth/guest.post.ts): no email of its own, no usable password.
  ['users', 'guest', 'integer not null default 0'],
  // users.email_verified_at: when the person confirmed their e-mail (server/utils/mail.ts); null = not yet. Changing the e-mail clears it.
  ['users', 'email_verified_at', 'text'],
  // model_calls metering (server/utils/usage.ts): who caused the call, what it used and what it cost. Older rows: null / 0.
  ['model_calls', 'studio_id', 'text'], ['model_calls', 'user_id', 'text'], ['model_calls', 'input_tokens', 'integer'], ['model_calls', 'output_tokens', 'integer'],
  ['model_calls', 'units', 'real'], ['model_calls', 'unit_kind', 'text'], ['model_calls', 'cost_usd', 'real'], ['model_calls', 'usage_source', 'text'],
  ['model_calls', 'usage_missing', 'integer not null default 0'], ['model_calls', 'price_missing', 'integer not null default 0'],
  // model_calls.detached_at: a billed row kept by a project reset as ledger only (resetData); hidden from every trace view.
  ['model_calls', 'detached_at', 'text'],
  // studios.stripe_customer_id: the studio's Stripe customer (server/utils/billing.ts); null until its owner first opens Checkout.
  ['studios', 'stripe_customer_id', 'text'],
  // studios.guest_template: on a guest demo template's studio only, written once its build finished (server/utils/guest.ts,
  // c196): JSON { key, content, built, projects }, so a restart reuses it instead of building another. Null everywhere else.
  ['studios', 'guest_template', 'text'],
  // subscriptions.addon: a Team subscription's AI limit add-on item as Stripe holds it now (c166, server/utils/billing.ts
  // storeSubscription): 2 | 5, null = none; what renews next. What a period gets is never kept here: it comes from the paid
  // invoice lines in addon_lines (c167, wallet.ts addonMultiplier).
  ['subscriptions', 'addon', 'integer'],
  // extractions.error_code: the wallet refusal code (AI_TRIAL_NEEDS_EMAIL…) of a failed run, so the Library renders the row from the studio's current state. Older rows: derived from the message.
  ['extractions', 'error_code', 'text'],
  // users.disabled_at: an operator disabled the account (server/utils/admin-users.ts); null = active. Disabled accounts can't log
  // in, their sessions and API tokens stop at the next request. Users are never deleted.
  ['users', 'disabled_at', 'text'],
  // users.sessions_from: ISO timestamp; any browser session without renewedAt or with renewedAt <= sessions_from is signed out
  // for the whole request (server/middleware/0.session-age.ts, server/utils/session.ts). Set on password reset or change; null =
  // never revoked. Agent API tokens (sb_...) stay active.
  ['users', 'sessions_from', 'text'],
  // users.palette: the colour palette the person picked (shared/utils/palettes.ts); null or an unknown value = the default.
  ['users', 'palette', 'text'],
  // facts.auto_rejected_doc/auto_rejected_reason: a pending candidate the system rejected when its document got a newer
  // version (importer.ts judgePendingCandidates): that version's id and why (changed | removed). Null = a person's decision.
  ['facts', 'auto_rejected_doc', 'text'], ['facts', 'auto_rejected_reason', 'text'],
  // facts.rerun_closed: the review re-run (review_reruns.id) that closed this pending candidate; null otherwise. Not a decision on
  // its merits: extraction makes the same candidate again (server/utils/rerun-review.ts).
  ['facts', 'rerun_closed', 'text'],
  // review_rerun_docs.stored/created_ids: a re-run's candidates for that document are committed (same transaction as the
  // candidates, extractInto onStored) and which ones; Resume finishes such a document without reading it again.
  ['review_rerun_docs', 'stored', 'integer not null default 0'], ['review_rerun_docs', 'created_ids', "text not null default '[]'"],
  // projects.language: the language everything the AI writes for the project is in (a code from shared/utils/language.ts
  // LANGUAGES, or a name a person typed); null = not detected yet. language_source: detected | person | sample.
  ['projects', 'language', 'text'], ['projects', 'language_source', 'text'],
  // projects.calendar: the story calendar (JSON, shared/utils/story-calendar.ts; null = story days D1, D2 …). Labels only:
  // story times stay day numbers in every table.
  ['projects', 'calendar', 'text'],
  // projects.calendar_suggest: the AI's calendar suggestion on the project's first import (server/utils/calendar-suggest.ts):
  // null = never asked; asking | waiting (a wallet refusal: asked again after the next extraction the AI runs) |
  // none | failed (asked once, nothing to offer) | suggested | dismissed | used (a person saved it) |
  // person (a person set the calendar first) | sample (samples stay story days). calendar_suggestion: the grounded suggestion
  // (JSON, shared/utils/calendar-suggestion.ts) while it is offered; calendar_suggested_at: when it was stored; calendar_suggest_doc: the document version it reads.
  ['projects', 'calendar_suggest', 'text'], ['projects', 'calendar_suggestion', 'text'], ['projects', 'calendar_suggested_at', 'text'], ['projects', 'calendar_suggest_doc', 'text'],
  // research_notes.settled: JSON { weak, claims } when the model said "established" and the app shows it as speculative
  // because claims lack a verified source or calculation (server/utils/research.ts settleVerdict); null = not downgraded.
  // The UI words it (English chrome); why stays the AI's own text in the project's language.
  ['research_notes', 'settled', 'text'],
  // documents.timeline_id: the timeline a document (every version row of it, like folder_id) belongs to; null = main.
  // facts.timeline_id: a person's per-fact override ('main' or a timeline id); null = the fact follows its document
  // (its first citation's). Effective timeline = override ?? document ?? main (server/utils/timelines.ts).
  // continuity_runs.timeline_id: the one timeline a continuity run read canon for; messages.timeline_id: the timeline an Ask
  // question was asked on (null = none chosen: a where-question then answers per timeline).
  ['documents', 'timeline_id', 'text'], ['facts', 'timeline_id', 'text'], ['continuity_runs', 'timeline_id', 'text'], ['messages', 'timeline_id', 'text'],
  // timelines.calendar: a branch's own story calendar (JSON, same shape as projects.calendar); null = the project calendar
  // (every timeline made before). Labels only: times stay day numbers (server/utils/calendar.ts calendars()).
  ['timelines', 'calendar', 'text'],
  // documents.role: canon (AI review reads it and proposes candidates) | reference (research material: searchable, read by
  // Research, never extracted). On every version row of a document, like folder_id; a new version inherits it. Every
  // document from before it is a canon source (server/utils/document-role.ts).
  // facts.role_closed: the role switch (document.role_set switch_id) that closed this pending candidate when its source was
  // set to reference; null otherwise. Not a decision on its merits: extraction makes it again, fresh, on switch-back.
  ['documents', 'role', `text not null default 'canon'`], ['facts', 'role_closed', 'text'],
  // facts.speaker: a claim's speaker (kind 'claim', c184: "Thomas says …"), the name as written; linked with role 'speaker' in
  // fact_entities. Null on every other fact and on claims from before it.
  ['facts', 'speaker', 'text'],
  // facts.participants: JSON array of the other names a sentence involves (per-entity extraction's "about", c184), each linked
  // with role 'participant'; null on every fact without any.
  ['facts', 'participants', 'text'],
  // projects.auto_extract: 1 = an upload (web, MCP) runs AI extraction on the new version, as before v1.1.0; 0 = it doesn't
  // (facts come from Create entity, Add fact and MCP proposals). Projects that exist when the column is added keep 1; a new
  // project is made with 0 (server/api/projects/index.post.ts and every other insert into projects). Sample loads always replay.
  ['projects', 'auto_extract', 'integer not null default 1'],
  // documents.type: works | world | research | notes; documents.work_state: draft | finished | published for works, null
  // otherwise (card c180, shared/utils/document-type.ts). On every version row of a document, like role; a new version inherits
  // them; only a person changes them (server/utils/document-role.ts setDocumentTypes). role stays, derived from the type.
  // Null type = a row from before the column: mapped once below (migrateDocumentTypes).
  ['documents', 'type', 'text'], ['documents', 'work_state', 'text'],
  // evidence.repinned_to (c181): the evidence row that re-pinned this canon citation on a newer version of its source; null =
  // a current citation (every older row), else history, kept so the old quote still opens its revision (recheck.ts repinCitations).
  ['evidence', 'repinned_to', 'text'],
  // evidence.absent_version: on a published text's earlier-wording citation ('prior_source') of a canon fact, the version of the
  // document a person said doesn't state the fact ("The text doesn't say this"); a later version asks again. Null = not asked
  // (server/utils/published.ts unquotedFacts).
  ['evidence', 'absent_version', 'integer'],
  // entity_runs.missing (c192): JSON array of the names an instruction asks for that the document's text doesn't hold ("Update
  // Corin" on a text with no Corin), so the dialog says so instead of "nothing new"; null on runs from before it and on runs
  // without an instruction (server/utils/entity-generation.ts readNames).
  ['entity_runs', 'missing', 'text'],
  // entity_runs.unsupported_words (c192f): JSON array of the words and numbers an instruction says that the document never
  // does ("40" in "Update Lena: Lena is 40 years old."), as typed, so the dialog says the text doesn't say them and the box
  // never adds facts; null on runs from before it and on runs without an instruction (entity-generation.ts readNames).
  ['entity_runs', 'unsupported_words', 'text'],
  // fact_entities.linked_from (c206): on a link Create entity made instead of a second copy of the same sentence (shared/utils/
  // store-once.ts), the page that keeps the fact; null on every other link. Read as "Linked from <page>" / "Also on: <page>".
  ['fact_entities', 'linked_from', 'text'],
  // changes.apply_mode: null for a normal change; 'from_here' or 'misread' for a change applied to a locked published fact.
  ['changes', 'apply_mode', 'text'],
  // changes.proposed_answer: optional new answer (value, or object for located_at) when proposing a change to a fact with an answer.
  ['changes', 'proposed_answer', 'text'],
  // facts.translated_*: confirmed translation stored beside a locked published fact so the published original stays canon.
  ['facts', 'translated_statement', 'text'], ['facts', 'translated_language', 'text'],
  ['facts', 'translated_by', 'text'], ['facts', 'translated_at', 'text'],
  // facts.merged_into: the pending candidate a person merged this (rejected) one into (POST /api/facts/merge); null otherwise.
  // evidence.merged_from / fact_entities.merged_from: on citations and twin links copied onto the survivor, the absorbed
  // candidate they came from; reopening that candidate takes these rows off a still-pending survivor (merge-candidates.ts).
  ['facts', 'merged_into', 'text'], ['evidence', 'merged_from', 'text'], ['fact_entities', 'merged_from', 'text']] as const

// The connection is shared only once it is fully set up: if the upgrade fails, it is closed and the next request tries again.
// A refused database (guardSchema) is never opened for writing, and stays refused.
export function useDb() {
  if (db) return db
  if (refused) throw refused
  mkdirSync('.data', { recursive: true })
  guardSchema()
  const conn = new DatabaseSync(DB_FILE, { timeout: 5000 }) // another process's write: wait for it, don't fail
  try {
    // WAL + synchronous NORMAL: a commit appends to the log instead of syncing the database file several times. With the default
    // rollback journal, a sample load (hundreds of commits) took ~25 s on a real disk and blocked every other request meanwhile.
    // Durable across app crashes; only a power loss can drop the last commits.
    // Checkpoints (copying the log into the database file, with fsyncs that took 0.1–0.8 s each on a real disk) run on a worker
    // thread with its own connection, not inside a request's commit; passive, so they never make a writer wait for them (on btrfs,
    // whose fsync holds the file's lock, a commit can still wait for one: see bulkWrite). The log is reused once a checkpoint has
    // caught up, and cut back to 64 MB then. The automatic checkpoint stays on at ~100 MB of log as a backstop: it only runs
    // inside a commit if the worker has stopped (it normally keeps the log far below that).
    conn.exec('pragma journal_mode = wal; pragma synchronous = normal; pragma wal_autocheckpoint = 25000; pragma journal_size_limit = 67108864')
    checkpointer ??= new Worker(`const { workerData: { file, lock } } = require('node:worker_threads')
      const db = new (require('node:sqlite').DatabaseSync)(file)
      setInterval(() => {
        if (Atomics.compareExchange(lock, 0, 0, 1) !== 0) return
        try { db.exec('pragma wal_checkpoint(passive)') } catch {} finally { Atomics.store(lock, 0, 0) }
      }, 1000)`, { eval: true, workerData: { file: DB_FILE, lock: checkpointLock } })
    checkpointer.unref()
    const user_version = schemaVersion(conn)
    if (user_version >= 12 && user_version < SCHEMA_VERSION) {
      if (user_version === 12) migrate12(conn)
      if (user_version <= 13) migrate13(conn)
      if (user_version <= 14) migrate14(conn)
      if (user_version <= 15) migrate15(conn)
      migrate16(conn)
    } else if (user_version === 0) {
      // Empty (guardSchema): schema and version in one transaction, so a crash can't leave tables at version 0 (refused next start).
      conn.exec('begin immediate')
      try {
        conn.exec(SCHEMA)
        conn.exec(`pragma user_version = ${SCHEMA_VERSION}`)
        conn.exec('commit')
      } catch (e) {
        conn.exec('rollback')
        throw e
      }
    } else if (user_version !== SCHEMA_VERSION) {
      throw new Error(`[db] ${DB_FILE} changed to schema version ${user_version} after it was checked; not opened`)
    }
    conn.exec(SCHEMA)
    // Columns added in place, no version bump (ADD_COLUMNS above).
    const hadSeenColumn = (conn.prepare('pragma table_info(users)').all() as { name: string }[]).some(r => r.name === 'last_seen_release')
    for (const [table, column, type] of ADD_COLUMNS) {
      if (!(conn.prepare(`pragma table_info(${table})`).all() as { name: string }[]).some(r => r.name === column))
        conn.exec(`alter table ${table} add column ${column} ${type}`)
    }
    // users.last_seen_release: the newest "What's new" release this person has seen (shared/utils/releases.ts, server/utils/whats-new.ts).
    // Every insert into users sets it to the newest release (a new account sees nothing); accounts that exist when the column is
    // first added start one release back, demo guests (no history with the product) at the newest. Column and baseline are ONE
    // transaction: a crash between them must not leave old accounts null, which would be rebaselined to the newest and never
    // see the release that shipped with this column.
    if (!hadSeenColumn) {
      conn.exec('begin immediate')
      try {
        conn.exec('alter table users add column last_seen_release text')
        conn.prepare('update users set last_seen_release = case when guest = 1 then ? else ? end where last_seen_release is null').run(latestReleaseKey(), previousReleaseKey())
        conn.exec('commit')
      } catch (e) {
        conn.exec('rollback')
        throw e
      }
    }
    // Projects with documents but no language (they existed before projects.language): detected from their first document, as
    // the first import of a new project does. Checked at every open (a few rows), so a crash right after the column was added
    // can't leave them unset; one whose first document doesn't say stays unset until its next import.
    {
      const first = conn.prepare(`select p.id, (select d.content from documents d where d.project_id = p.id order by d.rowid limit 1) content from projects p where p.language is null and exists (select 1 from documents d where d.project_id = p.id)`).all() as { id: string, content: string | null }[]
      const set = conn.prepare(`update projects set language = ?, language_source = 'detected' where id = ? and language is null`)
      for (const p of first) {
        const found = p.content ? detectLanguage(p.content) : null
        if (found) set.run(found, p.id)
      }
    }
    // Document metadata is normalised first; fact-link backfill then runs against a fully migrated library.
    migrateDocumentTypes(conn)
    verifyPendingQuotes(conn)
    // Every fact belongs to entities (c184, fact_entities): facts from before the table, and any a crash left without one, are
    // linked by name here (a name-only stub page where no page has the subject's identity). Idempotent: once linked, nothing to do.
    {
      const r = backfillFactLinks(conn)
      if (r.facts || r.dangling) console.log(`[db] fact links: ${r.facts} facts in ${r.projects} projects linked (${r.links} links, ${r.stubs} stub pages filed), ${r.dangling} links to removed pages dropped`)
    }
    // A calendar suggestion still asking when the process stopped never comes back: asked once, nothing stored.
    conn.exec(`update projects set calendar_suggest = 'failed' where calendar_suggest = 'asking'`)
    // studioUsage(): a studio's calls in a period, one indexed range scan.
    conn.exec('create index if not exists model_calls_studio on model_calls (studio_id, created_at)')
    // A background extraction runs in the process that queued it: one still unfinished now was cut off by a restart.
    conn.prepare(`update extractions set status = 'failed', error = ?, ended_at = ? where status in ('queued', 'reading', 'critic')`).run(INTERRUPTED, now())
    // A review re-run runs in the process that started it too: its documents not yet read stay waiting, for Resume.
    conn.prepare(`update review_reruns set status = 'failed', error = ?, error_code = 'INTERRUPTED', ended_at = ? where status = 'running'`).run(RERUN_INTERRUPTED, now())
    conn.prepare(`update review_rerun_docs set status = 'waiting' where status = 'reading'`).run()
    // An entity proposal an agent queued (Create entity over MCP) runs in the process that queued it too.
    conn.prepare(`update entity_proposals set status = 'failed', error = ? where status = 'reading'`).run(INTERRUPTED)
    // An entity generation run (Create entity, c182) reads in the process that started it: one still reading or extracting failed.
    conn.prepare(`update entity_runs set status = 'failed', error = ?, error_code = 'INTERRUPTED', updated_at = ? where status in ('reading', 'extracting')`).run(INTERRUPTED, now())
    // One running re-run per project, also across server processes (created after the line above, so rows left running can't block it).
    conn.exec(`create unique index if not exists review_reruns_one_running on review_reruns(project_id) where status = 'running'`)
  } catch (e) {
    conn.close()
    throw e
  }
  return (db = conn)
}

// What the database file itself says, not what this build expects.
export const schemaVersion = (d = useDb()) => (d.prepare('pragma user_version').get() as { user_version: number }).user_version

// v12 → v13: images gain source, caption and filename. A portrait uploaded before then had no history row (only the
// entity's own copy of the file); it becomes an upload row in use, with its own copy of the bytes, credited to whoever
// uploaded it per the audit trail. Nothing else changes, so the data survives the upgrade.
function migrate12(db: DatabaseSync) {
  const copies: string[] = []
  db.exec('begin')
  try {
    db.exec(`alter table images add column source text not null default 'generated';
      alter table images add column caption text not null default '';
      alter table images add column filename text`)
    const orphans = db.prepare(`select e.* from entities e where e.portrait_type is not null and not exists
      (select 1 from images i where i.project_id = e.project_id and i.target_type = 'entity' and i.target_id = e.id and i.applied_at is not null)`)
      .all() as { id: string, project_id: string, portrait_type: string, portrait_at: string | null, updated_at: string, updated_by: string | null, created_by: string | null }[]
    const uploader = db.prepare(`select actor, created_at from audit_events where project_id = ? and target_id = ? and event_type = 'entity.portrait_set' order by rowid desc limit 1`)
    const insert = db.prepare(`insert into images (id, target_type, target_id, prompt, style, model_id, mime, bytes, created_at, created_by, applied_at, project_id, source)
      values (?, 'entity', ?, '', 'none', '', ?, ?, ?, ?, ?, ?, 'upload')`)
    for (const e of orphans) {
      const from = join('.data', 'portraits', e.project_id, e.id)
      if (!existsSync(from)) continue
      const id = newId('img')
      const to = join('.data', 'portraits', e.project_id, id)
      copyFileSync(from, to)
      copies.push(to)
      const by = uploader.get(e.project_id, e.id) as { actor: string, created_at: string } | undefined
      const at = e.portrait_at ?? by?.created_at ?? e.updated_at
      insert.run(id, e.id, e.portrait_type, statSync(from).size, at, by?.actor ?? e.updated_by ?? e.created_by ?? '', at, e.project_id)
    }
    db.exec('pragma user_version = 13')
    db.exec('commit')
  } catch (err) {
    db.exec('rollback')
    for (const f of copies) rmSync(f, { force: true }) // the copies have no rows any more; a retry makes new ones
    throw err
  }
}

// v13 → v14: conflicts gain a severity, projects gain per-rule severity defaults. Existing conflicts get the rule's default
// (the rule table as it was at v14; a travel conflict whose gap was at least half the trip is soft, read from its stored
// rationale). Idempotent: columns are added only if missing. Nothing is dropped.
function migrate13(db: DatabaseSync) {
  const has = (t: string, c: string) => (db.prepare(`pragma table_info(${t})`).all() as { name: string }[]).some(r => r.name === c)
  db.exec('begin')
  try {
    if (!has('conflicts', 'severity')) db.exec(`alter table conflicts add column severity text not null default 'soft'`)
    if (!has('projects', 'severity_defaults')) db.exec(`alter table projects add column severity_defaults text not null default '{}'`)
    db.exec(`update conflicts set severity = case when rule in ('EXACT_TIME_LOCATION_OVERLAP', 'RELATIONSHIP_AFTER_END', 'TRAVEL_TIME_TOO_SHORT') then 'hard' else 'soft' end`)
    const near = db.prepare(`select id, rationale from conflicts where rule = 'TRAVEL_TIME_TOO_SHORT'`).all() as { id: string, rationale: string }[]
    const soften = db.prepare(`update conflicts set severity = 'soft' where id = ?`)
    for (const c of near) {
      // Anchored to the clause scanConflicts writes (lazy, first match), so a quoted statement later in the text cannot
      // supply the numbers. Unparseable text keeps the rule default (hard).
      const m = c.rationale.match(/^.*? has (-?\d+) min to get from .*?, but canon says the trip takes (\d+(?:\.\d+)?) min \("/s)
      if (m && Number(m[1]) >= Number(m[2]) / 2) soften.run(c.id)
    }
    db.exec('pragma user_version = 14')
    db.exec('commit')
  } catch (err) {
    db.exec('rollback')
    throw err
  }
}

// v14 → v15: evidence gains checked_version (a kept outdated citation; null everywhere before). Idempotent; nothing else changes.
function migrate14(db: DatabaseSync) {
  const has = (db.prepare('pragma table_info(evidence)').all() as { name: string }[]).some(r => r.name === 'checked_version')
  db.exec('begin')
  try {
    if (!has) db.exec('alter table evidence add column checked_version integer')
    db.exec('pragma user_version = 15')
    db.exec('commit')
  } catch (err) {
    db.exec('rollback')
    throw err
  }
}

// v15 → v16: documents lose unique (project_id, sha256), so a reverted draft can be a document's next version. SQLite cannot drop
// a table constraint: the table is rebuilt from its own stored definition (with the columns added in place since) and the rows
// copied as they are. Foreign keys are off for the swap; passages reference documents by name and find the new table.
function migrate15(db: DatabaseSync) {
  const def = (db.prepare(`select sql from sqlite_master where type = 'table' and name = 'documents'`).get() as { sql: string } | undefined)?.sql
  const unique = /,\s*unique\s*\(\s*project_id\s*,\s*sha256\s*\)/i
  db.exec('pragma foreign_keys = off')
  db.exec('begin')
  try {
    if (def && unique.test(def)) {
      db.exec(def.replace(unique, '').replace(/^create table\s+(?:if not exists\s+)?["`]?documents["`]?/i, 'create table documents_v16'))
      db.exec('insert into documents_v16 select * from documents')
      db.exec('drop table documents')
      db.exec('alter table documents_v16 rename to documents')
    }
    db.exec('pragma user_version = 16')
    db.exec('commit')
  } catch (err) {
    db.exec('rollback')
    throw err
  } finally {
    db.exec('pragma foreign_keys = on')
  }
}

// v16 → v17: the per-studio AI key setting is retired (c158): its columns on studios and model_calls are dropped. Only those
// columns; every row stays. Calls recorded as paid with a studio key keep usage_source = RETIRED_USAGE_SOURCE: model_calls is the
// ledger of real requests, so they stay as history (cost 0, never billed, never gated; usage.ts counts them in no billed sum).
// guardSchema refuses a database whose studios still hold key data (retiredKeyRows) before this runs: a stored key or its last
// error would be lost. Idempotent: a column is dropped only if present (a database from before it never had them).
export const RETIRED_KEY_COLUMNS = { studios: ['byok_provider', 'byok_key', 'byok_last4', 'byok_set_at', 'byok_set_by', 'byok_error', 'byok_error_at'], model_calls: ['byok_provider'] } as const
export const RETIRED_USAGE_SOURCE = 'byok'
const columnsOf = (db: DatabaseSync, table: string) => new Set((db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).map(r => r.name))
/** The studios in this file still holding AI key data (a stored key or its last error), worded for the refusal, or null. Read-only. */
export function retiredKeyRows(file: string): string | null {
  const probe = new DatabaseSync(file, { readOnly: true, timeout: 5000 })
  try {
    const has = columnsOf(probe, 'studios')
    const where = RETIRED_KEY_COLUMNS.studios.filter(c => has.has(c)).map(c => `${c} is not null`)
    const keys = where.length ? (probe.prepare(`select count(*) n from studios where ${where.join(' or ')}`).get() as { n: number }).n : 0
    return keys ? `${keys} studio${keys === 1 ? '' : 's'} with AI key data (a stored key or its last error)` : null
  } finally {
    probe.close()
  }
}
function migrate16(db: DatabaseSync) {
  // Immediate: the write lock is taken before table_info is read, so the columns checked are the columns dropped.
  db.exec('begin immediate')
  try {
    for (const [table, columns] of Object.entries(RETIRED_KEY_COLUMNS)) {
      const has = columnsOf(db, table)
      for (const c of columns) if (has.has(c)) db.exec(`alter table ${table} drop column ${c}`)
    }
    db.exec('pragma user_version = 17')
    db.exec('commit')
  } catch (err) {
    db.exec('rollback')
    throw err
  }
}

// Documents from before documents.type (card c180) get the type the contract maps from their role, origin and kind: a research
// promote's basis document (origin research) = research; reference = notes; a canon source = works (draft) when its kind is
// scene or recording or it is a manuscript chapter, else world. Per document key: when a version of it already has a type (an
// untyped row beside typed ones: an insert that bypassed the app), its latest typed version's type and state win, so a document
// keeps one type and one state; else every version gets its latest version's mapping. role is set again from the type
// (unchanged for a mapped row: the mapping keeps it). Idempotent: only rows with no type are touched. One transaction per project
// with such rows, audited document.type_migrated (actor system, counts per type) the first time for that project; a later open
// that finds stray untyped rows maps them without a second event.
function migrateDocumentTypes(conn: DatabaseSync) {
  const projects = conn.prepare('select distinct project_id from documents where type is null').all() as { project_id: string }[]
  for (const { project_id: project } of projects) {
    conn.exec('begin immediate')
    try {
      const keys = conn.prepare(`select d.filename, d.role, d.kind, d.name, d.origin from documents d where d.project_id = ? and d.version =
        (select max(version) from documents d2 where d2.project_id = d.project_id and d2.filename = d.filename)
        and exists (select 1 from documents d3 where d3.project_id = d.project_id and d3.filename = d.filename and d3.type is null)`).all(project) as { filename: string, role: string | null, kind: string, name: string, origin: string }[]
      const typed = conn.prepare(`select type, work_state from documents where project_id = ? and filename = ? and type is not null
        order by version desc limit 1`)
      const set = conn.prepare('update documents set type = ?, work_state = ?, role = ? where project_id = ? and filename = ? and type is null')
      const counts: Record<LibraryType, number> = { works: 0, world: 0, research: 0, notes: 0 }
      let versions = 0
      let kept = 0
      for (const k of keys) {
        const had = typed.get(project, k.filename) as { type: string, work_state: string | null } | undefined
        let type: LibraryType
        let state: WorkState | null
        if (had && isDocumentType(had.type)) {
          type = had.type
          state = workStateFor(type, isWorkState(had.work_state) ? had.work_state : null)
          kept++
        } else {
          type = k.origin === 'research' ? 'research' : defaultDocumentType(k.role === 'reference' ? 'reference' : 'canon', k.kind, k.name)
          state = workStateFor(type)
        }
        versions += Number(set.run(type, state, roleOfType(type), project, k.filename).changes)
        counts[type]++
      }
      const done = conn.prepare(`select 1 from audit_events where project_id = ? and event_type = 'document.type_migrated' limit 1`).get(project)
      if (!done && keys.length)
        conn.prepare('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)').run(newId('aud'), 'document.type_migrated', 'project', project, SYSTEM_ACTOR,
          JSON.stringify({ documents: keys.length, versions, ...counts, kept_from_typed_version: kept, work_state: 'draft',
            rule: 'research promote basis = research; reference = notes; canon = works (scene, recording, manuscript chapter) else world; a document with a typed version keeps its latest type and state' }), now(), project)
      conn.exec('commit')
    } catch (e) {
      conn.exec('rollback')
      throw e
    }
  }
}

// Revisit blocked evidence with the current matcher, on its cited version only. A hit never decides the candidate.
function verifyPendingQuotes(conn: DatabaseSync) {
  conn.exec('begin immediate')
  try {
    const rows = conn.prepare(`select e.id, e.project_id, e.fact_id, e.document_id, e.quote from evidence e
      join facts f on f.id = e.fact_id and f.project_id = e.project_id
      join documents d on d.id = e.document_id and d.project_id = e.project_id
      where f.status = 'pending' and e.verified = 0 order by e.document_id, e.rowid`).all() as
      { id: string, project_id: string, fact_id: string, document_id: string, quote: string }[]
    const read = conn.prepare('select id, text from passages where document_id = ? and project_id = ? order by ordinal')
    const verify = conn.prepare('update evidence set verified = 1, passage_id = ?, quote = ? where id = ?')
    const audit = conn.prepare('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)')
    type Change = { evidence_id: string, old_quote: string, new_quote: string }
    const changed = new Map<string, { project: string, changes: Change[] }>()
    let version: string | undefined
    let passages: { id: string, text: string }[] = []
    for (const row of rows) {
      if (version !== row.document_id) {
        version = row.document_id
        passages = read.all(version, row.project_id) as typeof passages
      }
      const hit = findQuotePassage(passages, row.quote)
      if (!hit) continue
      verify.run(hit.passage.id, hit.quote, row.id)
      if (!changed.has(row.fact_id)) changed.set(row.fact_id, { project: row.project_id, changes: [] })
      changed.get(row.fact_id)!.changes.push({ evidence_id: row.id, old_quote: row.quote, new_quote: hit.quote })
    }
    for (const [id, { project, changes }] of changed) {
      const [first, ...additional] = changes
      const detail = additional.length ? { ...first, additional } : first
      audit.run(newId('aud'), 'candidate.quote_verified', 'fact', id, SYSTEM_ACTOR, JSON.stringify(detail), now(), project)
    }
    conn.exec('commit')
    if (changed.size) console.log(`[db] quotes: ${changed.size} pending candidates verified`)
  } catch (e) {
    conn.exec('rollback')
    throw e
  }
}

// A review re-run (server/utils/rerun-review.ts) still running when the database opens was cut by a restart. Defined here, not
// there, so db.ts needs no other module to open (scripts/whats-new-check.ts opens it outside Nitro).
export const RERUN_INTERRUPTED = 'Interrupted by a restart. Resume to read the rest.'
export const newId = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 16)}`
export const now = () => new Date().toISOString()

// Waits for the next turn of the event loop, one waiter per turn: long synchronous work (a sample load, the guest demo's copy)
// pauses here between steps so other requests run in between, however many such jobs are running.
let turn: Promise<unknown> = Promise.resolve()
export const nextTurn = () => (turn = turn.then(() => new Promise(r => setTimeout(r, 0))))

// `begin immediate` takes the write lock before fn reads anything, so what fn checks (a type exists, which pages use it) still
// holds when it writes, even with another server process on the same file. Every tx writes, so nothing is serialised needlessly.
export function tx<T>(fn: () => T): T {
  const d = useDb()
  d.exec('begin immediate')
  try {
    const result = fn()
    d.exec('commit')
    return result
  } catch (e) {
    d.exec('rollback')
    throw e
  }
}

// Runs fn and always rolls back: shows exactly what fn would write without writing it. Safe because node:sqlite is
// synchronous, so no other request can run inside the transaction.
export function dryRun<T>(fn: () => T): T {
  const d = useDb()
  d.exec('begin')
  try {
    return fn()
  } finally {
    d.exec('rollback')
  }
}

// The actor is always the signed-in person making the request (set by server/middleware/access.ts). A request made through an
// MCP token stays that person's, marked via: 'mcp' with the token (a route's own `via` moves to via_also).
export function audit(eventType: string, targetType: string, targetId: string, detail: Record<string, unknown> = {}) {
  const { user, project, agent } = access()
  const id = newId('aud')
  const full = agent ? { ...detail, via: 'mcp', token_id: agent.token_id, token_name: agent.token_name, ...(detail.via != null && detail.via !== 'mcp' ? { via_also: detail.via } : {}) } : detail
  useDb().prepare('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, eventType, targetType, targetId, user.id, JSON.stringify(full), now(), project.id)
  return id
}
// The audit actor for what the system decided by itself, with no person deciding (a newer version rejecting a pending candidate).
export const SYSTEM_ACTOR = 'system'
export function systemAudit(eventType: string, targetType: string, targetId: string, detail: Record<string, unknown> = {}) {
  const id = newId('aud')
  useDb().prepare('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, eventType, targetType, targetId, SYSTEM_ACTOR, JSON.stringify(detail), now(), access().project.id)
  return id
}
// Writes the panel leaves out of the shared trail (a private draft's autosave, each chat message) are still audited when an
// MCP token makes them, so every agent write has a row naming its token. Ids and titles only, never a draft's text.
export function agentAudit(eventType: string, targetType: string, targetId: string, detail: Record<string, unknown> = {}) {
  if (access().agent) audit(eventType, targetType, targetId, detail)
}
// The API token the current request acts through, stored next to decided_by / reverted_by (null in the web app).
export const agentToken = () => access().agent?.token_id ?? null

// Empties the current project only. Other projects and studios are untouched. audit_events is append-only and stays:
// the caller appends a project.reset event, and events before it whose target was cleared read as removed (listAudit).
// Real provider requests (usage_source provider | estimate, and the retired RETIRED_USAGE_SOURCE rows from before v17) are the
// studio's usage ledger (server/utils/usage.ts), so a reset keeps them, detached: no trace text (input, result, error), hidden
// from Agent activity and the trace; replayed and no-request rows go.
export function resetData() {
  tx(() => {
    useDb().prepare(`update model_calls set detached_at = ?, input = null, output_summary = null, error = null, input_refs = '[]'
      where project_id = ? and detached_at is null and usage_source in ('provider', 'estimate', ?)`).run(now(), pid(), RETIRED_USAGE_SOURCE)
    useDb().prepare(`delete from model_calls where project_id = ? and detached_at is null`).run(pid())
    for (const t of ['fact_overrides', 'fact_entities', 'entity_runs', 'entity_proposals', 'timelines', 'review_rerun_docs', 'review_reruns', 'duplicate_dismissals', 'extractions', 'continuity_runs', 'critic_opinions', 'research_notes', 'messages', 'conversations', 'document_tags', 'tags', 'folders', 'notes', 'tasks', 'drafts', 'images', 'eval_runs', 'changes', 'conflicts', 'evidence', 'facts', 'recordings', 'passages', 'documents', 'entities', 'entity_merges'])
      useDb().prepare(`delete from ${t} where project_id = ?`).run(pid())
  })
  rmSync(portraitDir(), { recursive: true, force: true })
  rmSync(join(ORIGINALS_DIR, pid()), { recursive: true, force: true })
  rmSync(recordingDir(), { recursive: true, force: true })
}

// The project's audit trail. Targets of events before the latest project.reset were deleted by that reset (tokens and the
// project itself survive one), so those events carry target_removed instead of pointing at an id that no longer exists.
const SURVIVES_RESET = ['token', 'project', 'audit', 'question', 'user', 'share', 'entity_type']
// Metrics is for site admins only, and `eval.completed` carries its scores: for anyone else (and every MCP call) the row stays
// ("Metrics measured") with an empty detail. Redacted on read; the stored row is never changed (audit_events is append-only).
export function listAudit(order: 'asc' | 'desc', siteAdmin: boolean) {
  const db = useDb()
  const reset = (db.prepare(`select max(rowid) r from audit_events where project_id = ? and event_type = 'project.reset'`).get(pid()) as { r: number | null }).r ?? 0
  const rows = db.prepare(`select a.rowid seq, a.*, coalesce(u.name, case a.actor when 'stripe' then 'Stripe' when 'system' then 'CanonTracker' else 'Unknown user' end) actor_name from audit_events a left join users u on u.id = a.actor
    where a.project_id = ? order by a.rowid ${order === 'asc' ? 'asc' : 'desc'}`).all(pid()) as unknown as (AuditRow & { seq: number, actor_name: string })[]
  // calendar_timeline_id: the timeline whose calendar the row's story times read in (server/utils/calendar.ts): a fact's own
  // timeline; a timeline's branch point is a moment on its parent; anything else main (the project calendar).
  const view = rows.length ? timelineView() : undefined
  const parent = (d: Record<string, any>, id: string) => (typeof d.parent_id === 'string' ? d.parent_id : view?.rows.find(t => t.id === id)?.parent_id) ?? 'main'
  return rows.map(({ seq, ...r }) => {
    const detail = r.event_type === 'eval.completed' && !siteAdmin ? {} : JSON.parse(r.detail) as Record<string, any>
    const calendarTimeline = !view || view.none ? 'main' : r.target_type === 'fact' ? view.of({ id: r.target_id }) : r.target_type === 'timeline' ? parent(detail, r.target_id) : 'main'
    return { ...r, detail, calendar_timeline_id: calendarTimeline, target_removed: seq < reset && !SURVIVES_RESET.includes(r.target_type) }
  })
}

export interface Fact {
  id: string, kind: string, subject: string, predicate: string, object: string | null, value: string | null, statement: string
  t_from: number | null, t_to: number | null, time_label: string | null, precision: string | null
  status: string, confidence: number | null, origin: string, model_id: string | null, version: number
  supersedes_id: string | null, created_at: string, decided_at: string | null, rationale: string | null, decided_by: string | null, project_id: string
  created_by: string | null
  auto_rejected_doc?: string | null, auto_rejected_reason?: string | null, rerun_closed?: string | null, role_closed?: string | null
  timeline_id?: string | null // stored: the per-fact override; listFacts returns the effective timeline (timelines.ts)
  speaker?: string | null // a claim's speaker (kind 'claim', c184); null on every other fact
  participants?: string | null // JSON array of the other names a sentence involves (c184); null on facts without any
  translated_statement?: string | null // confirmed translation stored beside a locked published fact
  translated_language?: string | null
  translated_by?: string | null
  translated_at?: string | null
}

export interface DocumentRow {
  id: string, title: string, filename: string, name: string, kind: string, sha256: string, version: number, content: string, imported_at: string
  origin: string, created_by: string | null, folder_id: string | null, kind_source?: string | null, archived_at?: string | null
  timeline_id?: string | null, role?: DocumentRole, type?: LibraryType | null, work_state?: WorkState | null
}
export interface PassageRow { id: string, document_id: string, ordinal: number, start_line: number, end_line: number, text: string, start_ms?: number | null, end_ms?: number | null, speaker?: string | null }
export interface EvidenceRow {
  // document_filename: the file's own name; document_folder: the folder it is in now (null: Unfiled). document_key: the
  // document's identity (documents.filename), for matching only; never shown, since it can carry an older folder.
  id: string, passage_id: string | null, quote: string, verified: number, support: string, document_id: string, document_filename: string
  document_key: string, document_folder: string | null, document_title: string, document_kind: string, document_version: number, latest_version: number, start_line: number | null, end_line: number | null
  start_ms: number | null, end_ms: number | null // a recording transcript's passage: where it plays in the audio
  // Canon only, on a citation of an older version (server/utils/recheck.ts); null otherwise. latest_document_id: the source's
  // latest version; recheck_line: where an unchanged quote now sits in it; recheck_count: how many times the quote appears in
  // it (0 = gone, 2+ = ambiguous, so outdated).
  recheck: RecheckState | null, latest_document_id: string | null, recheck_line: number | null, recheck_count: number | null
  source: EvidenceSource // the cited document's type and state, from its latest version (card c180)
  // c181. The version this citation is pinned to is document_version. support_lost: canon only, the quote is gone from the latest
  // version (or repeated there) and no person kept it (= recheck 'outdated'). repinned_to: set on a history row, the evidence row that
  // took its place on a newer version; a fact's `evidence` lists current citations only, `evidence_history` the replaced ones.
  support_lost: boolean, repinned_to: string | null
  blocked_reason?: BlockedReason // pending unverified only (GET /api/facts): repeated | fragment | missing
}
export interface ConflictRow {
  id: string, left_fact_id: string, right_fact_id: string, rule: string, origin: string, model_id: string | null, rationale: string
  confidence: number, status: string, pair_hash: string, created_at: string, decided_at: string | null, decision_rationale: string | null
  decided_by: string | null, merge_audit_id: string | null, project_id: string, severity: 'hard' | 'soft'
}
export interface ChangeRow {
  id: string, target_fact_id: string, before_statement: string, proposed_statement: string, rationale: string, status: string
  impact: string | null, impact_stale: string | null, new_fact_id: string | null, reverted_fact_id: string | null, created_at: string, decided_at: string | null
  decision_rationale: string | null, reverted_at: string | null, revert_rationale: string | null
  decided_by: string | null, reverted_by: string | null, project_id: string, apply_mode?: 'from_here' | 'misread' | null, proposed_answer?: string | null
}
export interface AuditRow { id: string, event_type: string, target_type: string, target_id: string, actor: string, detail: string, created_at: string, project_id: string }
export interface ModelCallRow {
  id: string, purpose: string, model_id: string, answered_model: string | null, prompt_version: string, target_type: string, target_id: string, input_refs: string, input: string | null
  status: string, latency_ms: number, output_summary: string | null, error: string | null, created_at: string
  step: number | null, tool: string | null, tokens: number | null, effort: string | null
  studio_id: string | null, user_id: string | null, input_tokens: number | null, output_tokens: number | null, units: number | null, unit_kind: string | null
  cost_usd: number | null, usage_source: string | null, usage_missing: number, price_missing: number, detached_at: string | null
}

export function getFact(id: string) {
  const fact = useDb().prepare('select * from facts where id = ? and project_id = ?').get(id, pid()) as unknown as Fact | undefined
  if (!fact) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: `Fact ${id} not found.` })
  return fact
}

/** A stored quote already has a passage. Re-check the actual characters, including punctuation and case. */
export function isVerbatimQuote(text: string, quote: string | null | undefined): boolean {
  return !!quote && quote === quote.trim() && text.includes(quote)
}

// Yield only the first spelling that matched, even if it is ambiguous. A looser retry must not rescue a repeated quote.
// Version re-checks count all hits, while placement can stop at the first (long) or second (short).
export function* passageQuoteHits<T extends { text: string }>(passages: T[], quote: string, options: {
  recheck?: boolean, fold?: (p: T) => ReturnType<typeof foldQuoteText>, accept?: (text: string, quote: string) => boolean, selection?: boolean, edges?: 'word' | 'none'
} = {}) {
  for (const attempt of quoteAttempts(quote, options.recheck, options.selection)) {
    let matched = false
    const edges = options.edges === 'none' ? undefined
      : options.edges === 'word' ? { ...attempt, short: false }
      : { ...attempt, selection: options.selection }
    for (const passage of passages) {
      for (const words of attempt.words) {
        for (const hit of quoteHits(passage.text, words, options.fold?.(passage), edges)) {
          if (!isVerbatimQuote(passage.text, hit) || (options.accept && !options.accept(passage.text, hit))) continue
          matched = true
          yield { passage, quote: hit, short: attempt.short }
        }
      }
    }
    if (matched) return
  }
}

export type BlockedReason = 'repeated' | 'fragment' | 'missing'

/** Why an unverified quote could not be placed in its cited version: repeated (at word edges > 1x), fragment (present only as a
 * sentence scrap or cut inside a word), or missing. Reuses passageQuoteHits so matching rules stay in one place. */
export function blockedQuoteReason<T extends { text: string }>(passages: T[], quote: string | null | undefined, fold?: (p: T) => ReturnType<typeof foldQuoteText>): BlockedReason {
  const q = quote?.trim()
  if (!q || !passages.length) return 'missing'
  const atEdges = passageQuoteHits(passages, q, { fold, edges: 'word' })
  if (atEdges.next().value) return atEdges.next().value ? 'repeated' : 'fragment'
  return passageQuoteHits(passages, q, { fold, edges: 'none' }).next().value ? 'fragment' : 'missing'
}

/** Returns the matched passage and the quote exactly as that passage writes it; callers must store that string, not the input.
 * Matching folds typography (smart quotes, dashes, …, line breaks, Markdown emphasis: see quoteMatches), and the result still
 * passes isVerbatimQuote against the raw passage. A quote must sit inside one passage (a paragraph or heading): one that runs
 * across a blank line is refused, the same as the reader refusing a selection over two passages.
 * Short quotes must match whole words exactly once in this version, or once in the passage a person selected (`prefer`). */
export function findQuotePassage<T extends { text: string, id?: string }>(passages: T[], quote: string | null | undefined, prefer?: string | null, accept?: (text: string, quote: string) => boolean): { passage: T, quote: string } | undefined {
  const q = quote?.trim()
  if (!q) return
  // A person's selection (`prefer`) is tried alone first: a short quote there needs only to be once in that passage, and
  // need not be a whole utterance (the person picked those words). Anything else is placed across the whole version.
  const selected = prefer ? passages.find(p => p.id === prefer) : undefined
  if (selected) {
    const own = passageQuoteHits([selected], q, { accept, selection: true })
    const mine = own.next().value
    if (mine) return mine.short && own.next().value ? undefined : { passage: selected, quote: mine.quote }
  }
  const hits = passageQuoteHits(passages, q, { accept })
  const first = hits.next().value
  if (!first || (first.short && hits.next().value)) return
  return { passage: first.passage, quote: first.quote }
}

// Facts with their evidence resolved to document + line range, for the UI.
// latest_version > document_version means the citation points at an older version of the source (stale).
export function listFacts(where = '1 = 1', ...params: (string | number)[]) {
  const d = useDb()
  const facts = d.prepare(`select f.*, (select name from users u where u.id = f.decided_by) decided_by_name,
      (select name from users u where u.id = f.created_by) created_by_name,
      (select name from users u where u.id = f.translated_by) translated_by_name,
      (select name from api_tokens t where t.id = f.proposed_by_token) agent_name, (select name from users u where u.id = f.proposed_by_user) proposed_by_name,
      (select name from api_tokens t where t.id = f.decided_token) decided_via from facts f
    where f.project_id = ? and (${where}) order by f.rowid`).all(pid(), ...params) as unknown as (Fact & { decided_by_name: string | null, created_by_name: string | null, translated_by_name: string | null, agent_name: string | null, proposed_by_name: string | null, decided_via: string | null })[]
  const ev = d.prepare(`
    select e.id, e.passage_id, e.quote, e.verified, e.support, e.repinned_to, e.document_id, doc.name document_filename, doc.filename document_key, doc.folder_id,
      doc.title document_title, doc.kind document_kind, doc.version document_version, p.start_line, p.end_line, p.start_ms, p.end_ms,
      (select max(d2.version) from documents d2 where d2.filename = doc.filename and d2.project_id = doc.project_id) latest_version,
      (select json_object('document_id', l.id, 'title', l.title, 'type', l.type, 'work_state', l.work_state, 'role', l.role, 'kind', l.kind, 'name', l.name, 'origin', l.origin)
        from documents l where l.project_id = doc.project_id and l.filename = doc.filename order by l.version desc limit 1) source_json
    from evidence e join documents doc on doc.id = e.document_id left join passages p on p.id = e.passage_id
    where e.fact_id = ? order by e.rowid`)
  const folders = new Map<string, string | null>()
  const folderOf = (id: string | null) => {
    if (!id) return null
    if (!folders.has(id)) folders.set(id, folderPath(id))
    return folders.get(id)!
  }
  // Only the listed canon facts are classified, so a page asking for one fact pays for one fact, not the whole project.
  const canonIds = facts.filter(f => f.status === 'canon').map(f => f.id)
  const stale = canonIds.length ? new Map(staleCanonCitations(canonIds).map(c => [c.evidence_id, c])) : new Map<string, StaleCitation>()
  // timeline_id: where the fact lives (server/utils/timelines.ts: its override ?? its document's ?? main); timeline_set: a person set it on the fact.
  const timelines = facts.length ? timelineView() : undefined
  // c206: the pages a fact shows on only as a link (Create entity stored the sentence once), and the page that keeps it.
  const twins = twinLinksOf(facts.map(f => f.id))
  // Published-canon overrides (server/utils/published.ts): active "from here on" links, read once per listFacts call.
  const { overrideOf, overriddenBy } = overridesOf(facts.map(f => f.id), timelines)
  return facts.map((f) => {
    const all = (ev.all(f.id) as unknown as (EvidenceRow & { folder_id: string | null, source_json: string })[]).map(({ folder_id, source_json, ...e }) => {
      const c = stale.get(e.id)
      const recheck = c?.state ?? null
      return { ...e, source: evidenceSource(source_json), document_folder: folderOf(folder_id), recheck, latest_document_id: c?.latest_id ?? null, recheck_line: c?.to?.start_line ?? null, recheck_count: c?.count ?? null, support_lost: recheck === 'outdated' } as EvidenceRow
    })
    // Current citations (what the fact stands on now) and, apart, the rows a re-pin replaced: each still opens its own version.
    const evidence = all.filter(e => !e.repinned_to)
    const evidence_history = all.filter(e => e.repinned_to)
    // A fact needs re-checking when a citation's quote is gone from the latest version (outdated), or only a confirmation when
    // every such quote still reads the same (unchanged). Kept citations need nothing.
    const recheck = evidence.some(e => e.recheck === 'outdated') ? 'outdated' as const : evidence.some(e => e.recheck === 'unchanged') ? 'unchanged' as const : null
    // Rejected by the system for a newer version of its source (importer.ts): why, and that version (to link to it).
    // support_lost (c181): canon only; a quote is gone from the latest version of its source (or now repeated) and nobody kept it.
    // Derived from the citations, never stored, so a later version that restores the sentence clears it.
    const twin = twins.get(f.id)
    const { locked, locked_source, locked_sources } = lockFromEvidence(f.status, evidence)
    return {
      ...f, locked, locked_source, locked_sources,
      override_of: overrideOf.get(f.id) ?? null,
      overridden_by: overriddenBy.get(f.id) ?? [],
      kept_on: twin?.kept_on ?? null, also_on: twin?.also_on ?? [], timeline_id: timelines?.of(f) ?? 'main', timeline_set: f.timeline_id != null, recheck, support_lost: recheck === 'outdated', evidence, evidence_history, auto_rejected: f.status === 'rejected' && f.auto_rejected_doc ? autoRejected(f.auto_rejected_doc, f.auto_rejected_reason) : null,
    }
  })
}
// The cited document's standing (card c180): its type and Works state, read from its LATEST version (derived on every read, never
// stored on the fact), with that version's id and title. A row from before documents.type reads as the open-time mapping sets it
// (migrateDocumentTypes: a research promote's basis document, origin research, is Research, never Notes).
export interface EvidenceSource { document_id: string, title: string, type: LibraryType, work_state: WorkState | null }
function evidenceSource(json: string): EvidenceSource {
  const l = JSON.parse(json) as { document_id: string, title: string, type: string | null, work_state: string | null, role: string | null, kind: string, name: string, origin: string | null }
  const type = (['works', 'world', 'research', 'notes'] as const).find(t => t === l.type)
    ?? (l.origin === 'research' ? 'research' as const : defaultDocumentType(l.role === 'reference' ? 'reference' : 'canon', l.kind, l.name))
  return { document_id: l.document_id, title: l.title, type, work_state: workStateFor(type, l.work_state as WorkState | null) }
}
function autoRejected(documentId: string, reason: string | null | undefined) {
  const d = useDb().prepare('select title, version from documents where id = ? and project_id = ?').get(documentId, pid()) as { title: string, version: number } | undefined
  return { reason: reason === 'changed' ? 'changed' as const : 'removed' as const, document_id: documentId, version: d?.version ?? null, title: d?.title ?? null }
}

export const normEntity = (s: string | null | undefined) => s?.trim().toLowerCase() || null
