import { desc, eq } from "drizzle-orm";
import { auditEvents } from "@wana/schema/control-plane";
import { createDb } from "./db";

/** Mirrors apps/dashboard/app/data/services/audit-service.ts's AuditAction. */
export type AuditAction =
  | "org.create"
  | "org.rename"
  | "org.slug_change"
  | "member.role_change"
  | "member.transfer_ownership"
  | "invite.create"
  | "project.create"
  | "project.quota.update"
  | "apikey.issue"
  | "apikey.restore"
  | "apikey.revoke"
  | "notification.endpoint.create"
  | "notification.endpoint.update"
  | "notification.endpoint.rotate_secret"
  | "notification.rule.create"
  | "notification.rule.update"
  | "account.rename"
  | "pat.create";

export interface AuditInput {
  actorUserId?: string | null;
  orgId?: string | null;
  projectId?: string | null;
  action: AuditAction;
  payload?: Record<string, unknown>;
}

/**
 * Append-only audit log — best-effort, mirrors the dashboard's
 * recordAuditEvent so MCP-driven changes show up in the same org audit
 * trail as dashboard-driven ones. A write failure must never break the
 * action it records.
 */
export async function recordAuditEvent(d1: D1Database, input: AuditInput): Promise<void> {
  try {
    const db = createDb(d1);
    await db.insert(auditEvents).values({
      id: `aud_${crypto.randomUUID().replace(/-/g, "")}`,
      actorUserId: input.actorUserId ?? null,
      orgId: input.orgId ?? null,
      projectId: input.projectId ?? null,
      action: input.action,
      payloadJson: input.payload ? JSON.stringify(input.payload) : null,
      createdAt: new Date(),
    });
  } catch (err) {
    console.error("[mcp] recordAuditEvent failed:", input.action, err);
  }
}

export async function listAuditEventsForOrg(d1: D1Database, orgId: string, limit = 50) {
  const db = createDb(d1);
  return db
    .select({
      id: auditEvents.id,
      actorUserId: auditEvents.actorUserId,
      projectId: auditEvents.projectId,
      action: auditEvents.action,
      payloadJson: auditEvents.payloadJson,
      createdAt: auditEvents.createdAt,
    })
    .from(auditEvents)
    .where(eq(auditEvents.orgId, orgId))
    .orderBy(desc(auditEvents.createdAt))
    .limit(Math.min(Math.max(limit, 1), 200));
}
