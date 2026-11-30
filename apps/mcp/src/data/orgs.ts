import { and, asc, eq, gt, inArray } from "drizzle-orm";
import {
  organizations,
  organizationMembers,
  organizationInvites,
  users,
} from "@wana/schema/control-plane";
import { normalizeOrgSlug, hashHex } from "@wana/core";
import { createDb } from "./db";
import { recordAuditEvent } from "./audit";

export type OrgRole = "owner" | "admin" | "member";

const roleRank: Record<OrgRole, number> = { owner: 3, admin: 2, member: 1 };

export function orgRoleAtLeast(actual: OrgRole, required: OrgRole): boolean {
  return roleRank[actual] >= roleRank[required];
}

export const ORG_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** URL-safe secret for invite links — mirrors apps/dashboard/app/lib/invite-token.ts. */
function generateInvitePlainToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function getOrgMembership(
  d1: D1Database,
  userId: string,
  orgId: string
): Promise<OrgRole | null> {
  const db = createDb(d1);
  const rows = await db
    .select({ role: organizationMembers.role })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.userId, userId), eq(organizationMembers.orgId, orgId)))
    .limit(1);
  return (rows[0]?.role as OrgRole) ?? null;
}

export async function listOrganizationsForUser(d1: D1Database, userId: string) {
  const db = createDb(d1);
  const memberships = await db
    .select({ orgId: organizationMembers.orgId, role: organizationMembers.role })
    .from(organizationMembers)
    .where(eq(organizationMembers.userId, userId));
  const orgIds = memberships.map((m) => m.orgId);
  if (orgIds.length === 0) return [];
  const roleByOrg = new Map(memberships.map((m) => [m.orgId, m.role]));
  const rows = await db
    .select({ id: organizations.id, slug: organizations.slug, name: organizations.name })
    .from(organizations)
    .where(inArray(organizations.id, orgIds))
    .orderBy(asc(organizations.name));
  return rows.map((r) => ({ ...r, role: roleByOrg.get(r.id) as OrgRole }));
}

export async function listOrganizationMembersWithProfiles(d1: D1Database, orgId: string) {
  const db = createDb(d1);
  return db
    .select({
      userId: users.id,
      email: users.email,
      name: users.name,
      username: users.username,
      role: organizationMembers.role,
    })
    .from(organizationMembers)
    .innerJoin(users, eq(organizationMembers.userId, users.id))
    .where(eq(organizationMembers.orgId, orgId))
    .orderBy(asc(users.name));
}

export async function setMemberRole(
  d1: D1Database,
  input: { orgId: string; actorUserId: string; targetUserId: string; role: "admin" | "member" }
): Promise<void> {
  const actor = await getOrgMembership(d1, input.actorUserId, input.orgId);
  if (!actor || !orgRoleAtLeast(actor, "admin")) {
    throw new Error("メンバーのロール変更には admin 以上が必要です");
  }
  if (input.targetUserId === input.actorUserId) {
    throw new Error("自分自身のロールはここで変更できません");
  }
  const target = await getOrgMembership(d1, input.targetUserId, input.orgId);
  if (!target) throw new Error("対象はこのチームのメンバーではありません");
  if (target === "owner") {
    throw new Error("オーナーのロールはここで変更できません（オーナー移譲を使ってください）");
  }
  if (target === "admin" && actor !== "owner") {
    throw new Error("他の admin のロール変更は owner のみ可能です");
  }
  const db = createDb(d1);
  await db
    .update(organizationMembers)
    .set({ role: input.role })
    .where(and(eq(organizationMembers.orgId, input.orgId), eq(organizationMembers.userId, input.targetUserId)));
  await recordAuditEvent(d1, {
    actorUserId: input.actorUserId,
    orgId: input.orgId,
    action: "member.role_change",
    payload: { targetUserId: input.targetUserId, role: input.role },
  });
}

export async function transferOwnership(
  d1: D1Database,
  input: { orgId: string; actorUserId: string; targetUserId: string }
): Promise<void> {
  const actor = await getOrgMembership(d1, input.actorUserId, input.orgId);
  if (actor !== "owner") throw new Error("オーナー移譲はオーナーのみ実行できます");
  if (input.targetUserId === input.actorUserId) throw new Error("自分自身には移譲できません");
  const target = await getOrgMembership(d1, input.targetUserId, input.orgId);
  if (!target) throw new Error("対象はこのチームのメンバーではありません");
  const db = createDb(d1);
  await db.batch([
    db
      .update(organizationMembers)
      .set({ role: "owner" })
      .where(and(eq(organizationMembers.orgId, input.orgId), eq(organizationMembers.userId, input.targetUserId))),
    db
      .update(organizationMembers)
      .set({ role: "admin" })
      .where(and(eq(organizationMembers.orgId, input.orgId), eq(organizationMembers.userId, input.actorUserId))),
  ]);
  await recordAuditEvent(d1, {
    actorUserId: input.actorUserId,
    orgId: input.orgId,
    action: "member.transfer_ownership",
    payload: { targetUserId: input.targetUserId },
  });
}

export async function updateOrganizationDisplayName(
  d1: D1Database,
  input: { orgId: string; actingUserId: string; name: string }
): Promise<void> {
  const mrole = await getOrgMembership(d1, input.actingUserId, input.orgId);
  if (!mrole || !orgRoleAtLeast(mrole, "admin")) {
    throw new Error("チーム名を変更する権限がありません（admin 以上が必要です）");
  }
  const name = input.name.trim();
  if (!name) throw new Error("チーム名を入力してください");
  const db = createDb(d1);
  await db.update(organizations).set({ name }).where(eq(organizations.id, input.orgId));
  await recordAuditEvent(d1, {
    actorUserId: input.actingUserId,
    orgId: input.orgId,
    action: "org.rename",
    payload: { name },
  });
}

export async function updateOrganizationSlug(
  d1: D1Database,
  input: { orgId: string; actingUserId: string; newSlugRaw: string }
): Promise<{ slug: string }> {
  const mrole = await getOrgMembership(d1, input.actingUserId, input.orgId);
  if (!mrole || !orgRoleAtLeast(mrole, "admin")) {
    throw new Error("スラッグを変更する権限がありません（admin 以上が必要です）");
  }
  const slug = normalizeOrgSlug(input.newSlugRaw);
  if (slug.length < 2 || slug.length > 63 || !ORG_SLUG_RE.test(slug)) {
    throw new Error("スラッグは 2〜63 文字の英小文字・数字・ハイフンで指定してください");
  }
  const db = createDb(d1);
  const currentRows = await db
    .select({ slug: organizations.slug })
    .from(organizations)
    .where(eq(organizations.id, input.orgId))
    .limit(1);
  const currentSlug = currentRows[0]?.slug;
  if (!currentSlug) throw new Error("組織が見つかりません");
  if (currentSlug === slug) return { slug };
  const taken = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, slug)).limit(1);
  if (taken.length > 0) throw new Error("このスラッグは既に使われています");

  const now = Date.now();
  const { organizationSlugRedirects } = await import("@wana/schema/control-plane");
  await db.insert(organizationSlugRedirects).values({
    oldSlug: currentSlug,
    organizationId: input.orgId,
    createdAt: new Date(now),
  });
  await db.update(organizations).set({ slug }).where(eq(organizations.id, input.orgId));
  await recordAuditEvent(d1, {
    actorUserId: input.actingUserId,
    orgId: input.orgId,
    action: "org.slug_change",
    payload: { oldSlug: currentSlug, newSlug: slug },
  });
  return { slug };
}

export async function createOrganization(
  d1: D1Database,
  input: { name: string; slugRaw: string; actingUserId: string }
): Promise<{ id: string; slug: string }> {
  const name = input.name.trim();
  if (!name) throw new Error("チーム名を入力してください");
  const slug = normalizeOrgSlug(input.slugRaw);
  if (slug.length < 2 || slug.length > 63 || !ORG_SLUG_RE.test(slug)) {
    throw new Error("スラッグは 2〜63 文字の英小文字・数字・ハイフンで指定してください");
  }
  const db = createDb(d1);
  const taken = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, slug)).limit(1);
  if (taken.length > 0) throw new Error("このスラッグは既に使われています");

  const orgId = `org_${crypto.randomUUID().replace(/-/g, "")}`;
  await db.insert(organizations).values({ id: orgId, name, slug });
  await db.insert(organizationMembers).values({
    id: `om_${crypto.randomUUID().replace(/-/g, "")}`,
    orgId,
    userId: input.actingUserId,
    role: "owner",
  });
  await recordAuditEvent(d1, {
    actorUserId: input.actingUserId,
    orgId,
    action: "org.create",
    payload: { name, slug },
  });
  return { id: orgId, slug };
}

export async function createOrganizationInvite(
  d1: D1Database,
  input: {
    orgId: string;
    actingUserId: string;
    role: "admin" | "member";
    maxUses: number;
    ttlHours: number;
    invitedEmail?: string | null;
  }
): Promise<{ inviteId: string; plainToken: string }> {
  const mrole = await getOrgMembership(d1, input.actingUserId, input.orgId);
  if (!mrole || !orgRoleAtLeast(mrole, "admin")) {
    throw new Error("招待を作成する権限がありません（admin 以上が必要です）");
  }
  const ttlMs = Math.min(Math.max(Number(input.ttlHours) || 24, 1), 24 * 90) * 60 * 60 * 1000;
  const maxUses = Math.min(Math.max(Number(input.maxUses) || 1, 1), 10_000);
  let invitedEmail: string | null = null;
  if (input.invitedEmail?.trim()) invitedEmail = input.invitedEmail.trim().toLowerCase();

  const plainToken = generateInvitePlainToken();
  const tokenHash = await hashHex(plainToken);
  const now = Date.now();
  const inviteId = crypto.randomUUID();

  const db = createDb(d1);
  await db.insert(organizationInvites).values({
    id: inviteId,
    orgId: input.orgId,
    tokenHash,
    role: input.role,
    invitedEmail,
    invitedUsername: null,
    expiresAt: new Date(now + ttlMs),
    maxUses,
    useCount: 0,
    createdByUserId: input.actingUserId,
    createdAt: new Date(now),
  });
  await recordAuditEvent(d1, {
    actorUserId: input.actingUserId,
    orgId: input.orgId,
    action: "invite.create",
    payload: { inviteId, role: input.role, invitedEmail },
  });
  return { inviteId, plainToken };
}

export async function listPendingInvitesForOrg(d1: D1Database, orgId: string) {
  const db = createDb(d1);
  const now = Date.now();
  const rows = await db
    .select({
      id: organizationInvites.id,
      role: organizationInvites.role,
      invitedEmail: organizationInvites.invitedEmail,
      invitedUsername: organizationInvites.invitedUsername,
      expiresAt: organizationInvites.expiresAt,
      maxUses: organizationInvites.maxUses,
      useCount: organizationInvites.useCount,
      createdAt: organizationInvites.createdAt,
    })
    .from(organizationInvites)
    .where(and(eq(organizationInvites.orgId, orgId), gt(organizationInvites.expiresAt, new Date(now))));
  return rows.filter((r) => r.useCount < r.maxUses);
}
