import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { AgentSettings } from "@/lib/agent-settings";
import { DEFAULT_COUNTED_INPUTS, DEFAULT_RED_THRESHOLD, DEFAULT_YELLOW_THRESHOLD, type ClassInputKind } from "@/lib/class-settings";
import type { LocalizedText } from "@/lib/announcements";
import type { ModelLimits } from "@/lib/model-limits";
import type { ModelPrice } from "@/lib/model-price";

export type { AgentSettings };

// "manager" is an organization-only role: it can do what an editor can in every project of the organization and
// also manages the organization's members and credentials (docs/design.md, Authorization).
export const roleEnum = pgEnum("role", ["viewer", "editor", "manager"]);

export const organizations = pgTable("organizations", {
  id: text("id").primaryKey(), // OpenAI organization id (org-...)
  name: text("name").notNull(),
  active: boolean("active").notNull().default(true),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});

export const projects = pgTable(
  "projects",
  {
    id: text("id").primaryKey(), // OpenAI project id (proj_...)
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("projects_org_idx").on(t.organizationId)],
);

export const users = pgTable(
  "users",
  {
    email: text("email").primaryKey(),
    name: text("name"),
    isAdmin: boolean("is_admin").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    /** Announcements changed after this are unread; null until the person opens the announcements page. */
    announcementsSeenAt: timestamp("announcements_seen_at", { withTimezone: true }),
    /**
     * The Google account ID (the OpenID `sub`) seen at the last Google sign-in. The chat backend and Logs identify a
     * person only by it, so it is what ties a Studio user to their turns. Null until the person signs in again, and
     * for development sign-ins. Unique, so one Google account never claims two Studio users.
     */
    googleSub: text("google_sub"),
    /**
     * How the person appears to the chat app when they have Studio access and are also a student of a class: `full`
     * keeps their own rights there, `class` limits them to the class's agents like any student. Studio itself is not
     * affected, and it means nothing to an account that is not both.
     */
    appAccess: text("app_access").notNull().default("full"),
  },
  (t) => [uniqueIndex("users_google_sub_uq").on(t.googleSub), check("users_app_access_values", sql`${t.appAccess} in ('full', 'class')`)],
);

/** One row per sign-in: where it came from (address and, once looked up, place) so an administrator can spot an unfamiliar login. Rows older than loginRetentionDays are deleted on the next sign-in. */
export const loginEvents = pgTable(
  "login_events",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    userEmail: text("user_email")
      .notNull()
      .references(() => users.email, { onDelete: "cascade" }),
    /** Null when the proxy sent no usable address. */
    ip: text("ip"),
    countryCode: text("country_code"),
    country: text("country"),
    region: text("region"),
    city: text("city"),
    isp: text("isp"),
    /** When the place was filled in; null while the lookup is pending or failed. */
    geoAt: timestamp("geo_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("login_events_user_idx").on(t.userEmail, t.createdAt)],
);

export const memberships = pgTable(
  "memberships",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    userEmail: text("user_email")
      .notNull()
      .references(() => users.email, { onDelete: "cascade" }),
    organizationId: text("organization_id").references(() => organizations.id),
    projectId: text("project_id").references(() => projects.id),
    role: roleEnum("role").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("memberships_user_org_uq").on(t.userEmail, t.organizationId),
    uniqueIndex("memberships_user_project_uq").on(t.userEmail, t.projectId),
    check(
      "memberships_one_scope",
      sql`(${t.organizationId} is null) <> (${t.projectId} is null)`,
    ),
  ],
);

export const agents = pgTable(
  "agents",
  {
    id: text("id").primaryKey(), // pmpt_... (imported) or agt_... (created here)
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    publishedVersion: integer("published_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [index("agents_project_idx").on(t.projectId)],
);

export const agentPins = pgTable(
  "agent_pins",
  {
    userEmail: text("user_email").notNull().references(() => users.email, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.userEmail, t.agentId] }), index("agent_pins_agent_idx").on(t.agentId)],
);

/**
 * One Responses API input message. `content` is plain text unless the
 * imported prompt held non-text parts (images, files), which are kept as the
 * raw content-part list so nothing is lost.
 */
export type InstructionMessage = {
  role: "developer" | "system" | "user" | "assistant";
  content: string | Record<string, unknown>[];
};

export const agentVersions = pgTable(
  "agent_versions",
  {
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    version: integer("version").notNull(),
    model: text("model").notNull(),
    instructions: jsonb("instructions").$type<InstructionMessage[]>().notNull(),
    tools: jsonb("tools").$type<Record<string, unknown>[]>().notNull(),
    settings: jsonb("settings").$type<AgentSettings>().notNull(),
    note: text("note").notNull().default(""),
    createdBy: text("created_by"), // null for imported versions
    source: text("source").notNull().default("studio"), // "studio" | "openai-import"
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.version] })],
);

export type SecretGrant = {
  projectId: string;
  serverUrl: string;
  field: string;
};

export const secrets = pgTable("secrets", {
  name: text("name").primaryKey(),
  description: text("description").notNull().default(""),
  ciphertext: text("ciphertext").notNull(),
  grants: jsonb("grants").$type<SecretGrant[]>().notNull().default([]),
  /** The organization that owns the secret and whose managers may change it; null means only admins may. */
  organizationId: text("organization_id").references(() => organizations.id),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * OpenAI project keys, sealed like the other secrets (docs/api-key-management.md). The fingerprint is the SHA-256
 * of the key, so a presented key is found without decrypting anything. Revoking a key removes the sealed value,
 * which is why a row has a ciphertext exactly while it is not revoked, and a key can be added again afterwards.
 */
export const projectKeys = pgTable(
  "project_keys",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    ciphertext: text("ciphertext"),
    fingerprint: text("fingerprint").notNull(),
    lastFour: text("last_four").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: text("revoked_by"),
  },
  (t) => [
    index("project_keys_project_idx").on(t.projectId),
    uniqueIndex("project_keys_active_fingerprint_idx").on(t.fingerprint).where(sql`${t.revokedAt} is null`),
    check("project_keys_sealed_while_active", sql`(${t.revokedAt} is null) = (${t.ciphertext} is not null)`),
  ],
);

/**
 * Registry keys Studio does not hold, as the admin page has met them (docs/api-key-management.md, drift detection).
 * The fingerprint identifies the key without keeping it; `firstSeenAt` is when an administrator's page first read it,
 * and a key an administrator has acknowledged stops counting as something to deal with.
 * A page never asks OpenAI about a key, so what is known about one comes from the last import, in `checkResult`.
 */
export const registryFindings = pgTable(
  "registry_findings",
  {
    fingerprint: text("fingerprint").primaryKey(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedBy: text("acknowledged_by"),
    /** What OpenAI said when an import last asked about the key: not confirmed, or confirmed for a project Studio does not hold. Null until asked. */
    checkResult: text("check_result"),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
  },
  (t) => [check("registry_findings_check_result", sql`${t.checkResult} is null or ${t.checkResult} in ('refused', 'unknown_project')`)],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    actor: text("actor"),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_target_idx").on(t.targetType, t.targetId)],
);

/** Notices shown on the announcements page; administrators write them in the admin page, in as many languages as they like. */
export const announcements = pgTable(
  "announcements",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    title: jsonb("title").$type<LocalizedText>().notNull(),
    body: jsonb("body").$type<LocalizedText>().notNull(),
    /** Shown as a strip above every page until a viewer closes it; only the newest such announcement is shown. */
    banner: boolean("banner").notNull().default(false),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("announcements_published_idx").on(t.publishedAt)],
);

/** Models offered in the editor's dropdown, in display order; administrators edit them in the admin page. */
export const modelPresets = pgTable("model_presets", {
  model: text("model").primaryKey(),
  /** Selecting this model warns that it may cost more. */
  costly: boolean("costly").notNull().default(false),
  /** What the model accepts for temperature, top_p, reasoning effort and verbosity; null = not measured, nothing enforced. */
  limits: jsonb("limits").$type<ModelLimits>(),
  /** Standard short-context USD per million tokens, shown next to the model name; null = not shown. */
  price: jsonb("price").$type<ModelPrice>(),
  position: integer("position").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Request and error events, written by Studio itself (source "studio") and pushed by the backend ("backend") for the
 * admin page. Rows older than the retention are deleted by the writer; see docs/logging.md.
 */
export const requestLogs = pgTable(
  "request_logs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    ts: timestamp("ts", { withTimezone: true }).notNull(),
    source: text("source").notNull(),
    event: text("event").notNull(),
    route: text("route"),
    status: integer("status"),
    ms: integer("ms"),
    projectId: text("project_id"),
    agentId: text("agent_id"),
    /** Every other field of the log line. */
    detail: jsonb("detail").$type<Record<string, unknown>>(),
  },
  (t) => [index("request_logs_ts_idx").on(t.ts), index("request_logs_source_event_ts_idx").on(t.source, t.event, t.ts)],
);

/**
 * A teacher's class. Visibility follows class_teachers (the creator is added there when the class is created), so
 * createdBy is only a record of who made it and may become null when that user is deleted.
 */
export const classes = pgTable(
  "classes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    createdBy: text("created_by").references(() => users.email, { onDelete: "set null" }),
    /** What a robot or tablet types to enter class mode. It identifies the class and is not a secret; teachers can reset it. */
    classCode: text("class_code").notNull(),
    redThreshold: integer("red_threshold").notNull().default(DEFAULT_RED_THRESHOLD),
    yellowThreshold: integer("yellow_threshold").notNull().default(DEFAULT_YELLOW_THRESHOLD),
    /** The reporting period, both ends inclusive; null means open on that side. */
    statsFrom: date("stats_from"),
    statsTo: date("stats_to"),
    countedInputs: jsonb("counted_inputs").$type<ClassInputKind[]>().notNull().default([...DEFAULT_COUNTED_INPUTS]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("classes_class_code_uq").on(t.classCode),
    check("classes_thresholds_ordered", sql`${t.redThreshold} >= 0 and ${t.yellowThreshold} >= ${t.redThreshold}`),
    check("classes_period_ordered", sql`${t.statsFrom} is null or ${t.statsTo} is null or ${t.statsFrom} <= ${t.statsTo}`),
  ],
);

export const classTeachers = pgTable(
  "class_teachers",
  {
    classId: uuid("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "cascade" }),
    teacherEmail: text("teacher_email")
      .notNull()
      .references(() => users.email, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.classId, t.teacherEmail] }), index("class_teachers_teacher_idx").on(t.teacherEmail)],
);

/**
 * One row is one student of one class, and it is the student's identity: the web binds a Google account to it, the
 * robot reaches it by class code and student number. Removing a student only sets removedAt, so history is kept.
 */
export const roster = pgTable(
  "roster",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    classId: uuid("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "cascade" }),
    studentNo: text("student_no").notNull(),
    name: text("name").notNull(),
    /** SHA-256 of the personal invite code; the code is not stored but derived again from the row and `inviteGeneration` (see invite-code.ts). */
    inviteHash: text("invite_hash").notNull(),
    boundEmail: text("bound_email").references(() => users.email, { onDelete: "set null" }),
    /** The Google account ID (see users.googleSub) at binding time, which is what the chat backend and Logs know the student by. */
    boundSub: text("bound_sub"),
    boundAt: timestamp("bound_at", { withTimezone: true }),
    /** An email the teacher expects this student to sign in with; the first sign-in with it binds the row (see claimPendingBindings). */
    pendingEmail: text("pending_email"),
    /** How many links this row has had. The code is derived from the row and this number, so a teacher can see the link again without it being stored; 0 means none has been made. */
    inviteGeneration: integer("invite_generation").notNull().default(0),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("roster_invite_hash_uq").on(t.inviteHash),
    // A removed row frees its student number and its account, so the same person can be added again.
    uniqueIndex("roster_active_student_no_uq").on(t.classId, t.studentNo).where(sql`${t.removedAt} is null`),
    uniqueIndex("roster_active_bound_email_uq").on(t.classId, t.boundEmail).where(sql`${t.removedAt} is null`),
    uniqueIndex("roster_active_pending_email_uq").on(t.classId, t.pendingEmail).where(sql`${t.removedAt} is null and ${t.pendingEmail} is not null`),
    index("roster_bound_sub_idx").on(t.boundSub),
  ],
);

/** The agents a class may use. The project and organization follow from the agent. */
export const classAgents = pgTable(
  "class_agents",
  {
    classId: uuid("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.classId, t.agentId] }), index("class_agents_agent_idx").on(t.agentId)],
);

/**
 * Agents given to single students, on top of the ones the whole class has (`classAgents`). What a student can use is
 * the union of the two, the same rule as for a student who is in several classes. The row goes with the roster row.
 */
export const rosterAgents = pgTable(
  "roster_agents",
  {
    rosterId: uuid("roster_id")
      .notNull()
      .references(() => roster.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.rosterId, t.agentId] }), index("roster_agents_agent_idx").on(t.agentId)],
);

/**
 * A class's own thresholds for one agent, in place of the class's thresholds when the statistics look at that agent alone
 * or count the agents a student has met the target of. Kept by class and agent, not by assignment, since an agent can
 * reach a class both as the whole class's and as single students'. The overall status still uses the class's thresholds.
 */
export const classAgentThresholds = pgTable(
  "class_agent_thresholds",
  {
    classId: uuid("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    redThreshold: integer("red_threshold").notNull(),
    yellowThreshold: integer("yellow_threshold").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.classId, t.agentId] }),
    index("class_agent_thresholds_agent_idx").on(t.agentId),
    check("class_agent_thresholds_ordered", sql`${t.redThreshold} >= 0 and ${t.yellowThreshold} >= ${t.redThreshold}`),
  ],
);
