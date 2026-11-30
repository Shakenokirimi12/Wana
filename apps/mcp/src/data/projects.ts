import { and, asc, eq } from "drizzle-orm";
import { projects, organizations, apiKeys } from "@wana/schema/control-plane";
import {
  apiKeyHint,
  generateNumericExternalId,
  generateSentryPublicKey,
  hashHex as hashDsnKey,
} from "@wana/core";
import { createDb } from "./db";
import { recordAuditEvent } from "./audit";
import { getProjectRoleForUser } from "./access";
import { getOrgMembership, orgRoleAtLeast } from "./orgs";
import type { Env } from "../types";

const PROJECT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}[a-zA-Z0-9]$/;

export async function listApiKeysForProject(d1: D1Database, projectId: string, actingUserId: string) {
  const role = await getProjectRoleForUser(d1, actingUserId, projectId);
  if (!role) throw new Error("このプロジェクトの API キーを閲覧する権限がありません");
  const db = createDb(d1);
  return db
    .select({ id: apiKeys.id, hint: apiKeys.hint, isActive: apiKeys.isActive, createdAt: apiKeys.createdAt })
    .from(apiKeys)
    .where(eq(apiKeys.projectId, projectId))
    .orderBy(asc(apiKeys.createdAt));
}

export async function issueApiKeyForProject(
  d1: D1Database,
  projectId: string,
  actingUserId: string
): Promise<{ plainKey: string; hint: string }> {
  const role = await getProjectRoleForUser(d1, actingUserId, projectId);
  if (!role || !orgRoleAtLeast(role, "admin")) {
    throw new Error("APIキーの発行には admin 以上の権限が必要です");
  }
  const db = createDb(d1);
  const plainKey = generateSentryPublicKey();
  const keyHash = await hashDsnKey(plainKey);
  const hint = apiKeyHint(plainKey);
  await db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    projectId,
    keyHash,
    hint,
    isActive: true,
    createdAt: new Date(),
  });
  await recordAuditEvent(d1, {
    actorUserId: actingUserId,
    projectId,
    action: "apikey.issue",
    payload: { hint },
  });
  return { plainKey, hint };
}

export async function setApiKeyActive(
  d1: D1Database,
  projectId: string,
  keyId: string,
  isActive: boolean,
  actingUserId: string
): Promise<void> {
  const role = await getProjectRoleForUser(d1, actingUserId, projectId);
  if (!role || !orgRoleAtLeast(role, "admin")) {
    throw new Error("APIキーの変更には admin 以上の権限が必要です");
  }
  const db = createDb(d1);
  await db.update(apiKeys).set({ isActive }).where(and(eq(apiKeys.id, keyId), eq(apiKeys.projectId, projectId)));
  await recordAuditEvent(d1, {
    actorUserId: actingUserId,
    projectId,
    action: isActive ? "apikey.restore" : "apikey.revoke",
    payload: { keyId },
  });
}

export async function updateProjectQuota(
  d1: D1Database,
  input: {
    projectId: string;
    actingUserId: string;
    retentionDays: number;
    maxEventsPerMonth: number | null;
  }
): Promise<void> {
  const role = await getProjectRoleForUser(d1, input.actingUserId, input.projectId);
  if (!role || !orgRoleAtLeast(role, "admin")) {
    throw new Error("プロジェクト設定の変更には admin 以上が必要です");
  }
  const clampedRetention = Math.max(1, Math.min(365, Math.floor(input.retentionDays)));
  const clampedQuota =
    input.maxEventsPerMonth === null ? null : Math.max(1, Math.floor(input.maxEventsPerMonth));
  const db = createDb(d1);
  await db
    .update(projects)
    .set({ retentionDays: clampedRetention, maxEventsPerMonth: clampedQuota })
    .where(eq(projects.id, input.projectId));
  await recordAuditEvent(d1, {
    actorUserId: input.actingUserId,
    projectId: input.projectId,
    action: "project.quota.update",
    payload: { retentionDays: clampedRetention, maxEventsPerMonth: clampedQuota },
  });
}

export async function createProjectWithApiKey(
  d1: D1Database,
  env: Env,
  input: { orgId: string; name: string; projectId?: string; actingUserId: string }
): Promise<{ projectId: string; externalId: number; doId: string; plainKey: string; hint: string }> {
  const name = input.name.trim();
  if (!name) throw new Error("Project name is required");

  let projectId = input.projectId?.trim();
  if (!projectId) projectId = `wan_${crypto.randomUUID()}`;
  if (projectId.length < 2 || !PROJECT_ID_RE.test(projectId)) {
    throw new Error("Project ID must be 2–64 chars: letters, numbers, underscore, hyphen, dot");
  }

  const db = createDb(d1);
  const orgRows = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, input.orgId)).limit(1);
  if (orgRows.length === 0) throw new Error("Organization not found");

  const mrole = await getOrgMembership(d1, input.actingUserId, input.orgId);
  if (!mrole) throw new Error("この組織にプロジェクトを作成する権限がありません");
  if (!orgRoleAtLeast(mrole, "admin")) {
    throw new Error("プロジェクト作成には admin 以上の必要があります（member にはできません）");
  }

  const existing = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1);
  if (existing.length > 0) throw new Error("Project ID already exists");

  const doId = env.PROJECT_DO.newUniqueId().toString();
  const plainKey = generateSentryPublicKey();
  const keyHash = await hashDsnKey(plainKey);
  const hint = apiKeyHint(plainKey);
  const now = Date.now();

  let externalId = generateNumericExternalId();
  for (let attempt = 0; attempt < 5; attempt++) {
    const clash = await db.select({ id: projects.id }).from(projects).where(eq(projects.externalId, externalId)).limit(1);
    if (clash.length === 0) break;
    externalId = generateNumericExternalId();
  }

  await db.insert(projects).values({
    id: projectId,
    orgId: input.orgId,
    name,
    doId,
    externalId,
    createdAt: new Date(now),
  });
  await db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    projectId,
    keyHash,
    hint,
    isActive: true,
    createdAt: new Date(now),
  });
  await recordAuditEvent(d1, {
    actorUserId: input.actingUserId,
    orgId: input.orgId,
    projectId,
    action: "project.create",
    payload: { name, hint },
  });

  return { projectId, externalId, doId, plainKey, hint };
}
