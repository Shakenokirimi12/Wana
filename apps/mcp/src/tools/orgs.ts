import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Env } from "../types";
import {
  createOrganization,
  createOrganizationInvite,
  getOrgMembership,
  listOrganizationMembersWithProfiles,
  listOrganizationsForUser,
  listPendingInvitesForOrg,
  orgRoleAtLeast,
  setMemberRole,
  transferOwnership,
  updateOrganizationDisplayName,
  updateOrganizationSlug,
} from "../data/orgs";
import { text } from "./shared";

async function requireMember(env: Env, userId: string, orgId: string) {
  const role = await getOrgMembership(env.DB_CONTROL, userId, orgId);
  if (!role) {
    throw new Error(`Organization "${orgId}" was not found, or you are not a member of it.`);
  }
  return role;
}

/**
 * Matches apps/dashboard/app/routes/settings/team/[slug].tsx, where pending
 * invites are only fetched for `canAdmin` (a plain member sees none there).
 */
async function requireOrgAdmin(env: Env, userId: string, orgId: string) {
  const role = await requireMember(env, userId, orgId);
  if (!orgRoleAtLeast(role, "admin")) {
    throw new Error(`You don't have admin access to organization "${orgId}".`);
  }
  return role;
}

export function registerOrgTools(server: McpServer, env: Env, userId: string): void {
  server.registerTool(
    "list_organizations",
    {
      title: "List organizations",
      description: "List every organization the caller belongs to, with their role in each.",
    },
    async () => {
      const rows = await listOrganizationsForUser(env.DB_CONTROL, userId);
      return text(rows);
    }
  );

  server.registerTool(
    "create_organization",
    {
      title: "Create organization",
      description: "Create a new organization. The caller becomes its owner.",
      inputSchema: {
        name: z.string().min(1).describe("Display name"),
        slug: z.string().min(1).describe("URL slug (lowercased, hyphens; 2-63 chars)"),
      },
    },
    async ({ name, slug }) => {
      const result = await createOrganization(env.DB_CONTROL, { name, slugRaw: slug, actingUserId: userId });
      return text(result);
    }
  );

  server.registerTool(
    "update_organization",
    {
      title: "Update organization",
      description: "Rename an organization and/or change its slug (admin+). Provide at least one field.",
      inputSchema: {
        orgId: z.string(),
        name: z.string().min(1).optional(),
        slug: z.string().min(1).optional(),
      },
    },
    async ({ orgId, name, slug }) => {
      if (!name && !slug) throw new Error("Provide at least one of name/slug.");
      const results: Record<string, unknown> = {};
      // Slug first: it is the step that can be rejected (format, already taken), so a
      // failure leaves the organization untouched instead of half-updated.
      if (slug) {
        const r = await updateOrganizationSlug(env.DB_CONTROL, { orgId, actingUserId: userId, newSlugRaw: slug });
        results.slug = r.slug;
      }
      if (name) {
        await updateOrganizationDisplayName(env.DB_CONTROL, { orgId, actingUserId: userId, name });
        results.name = name;
      }
      return text(results);
    }
  );

  server.registerTool(
    "list_organization_members",
    {
      title: "List organization members",
      description: "List an organization's members with their role.",
      inputSchema: { orgId: z.string() },
    },
    async ({ orgId }) => {
      await requireMember(env, userId, orgId);
      const rows = await listOrganizationMembersWithProfiles(env.DB_CONTROL, orgId);
      return text(rows);
    }
  );

  server.registerTool(
    "update_member_role",
    {
      title: "Update member role",
      description:
        "Change a member's role between admin/member (admin+; only an owner may touch another admin).",
      inputSchema: {
        orgId: z.string(),
        targetUserId: z.string(),
        role: z.enum(["admin", "member"]),
      },
    },
    async ({ orgId, targetUserId, role }) => {
      await setMemberRole(env.DB_CONTROL, { orgId, actorUserId: userId, targetUserId, role });
      return text(`${targetUserId} is now ${role} in ${orgId}.`);
    }
  );

  server.registerTool(
    "transfer_organization_ownership",
    {
      title: "Transfer organization ownership",
      description: "Transfer org ownership to another member (owner-only). The caller becomes admin.",
      inputSchema: { orgId: z.string(), targetUserId: z.string() },
    },
    async ({ orgId, targetUserId }) => {
      await transferOwnership(env.DB_CONTROL, { orgId, actorUserId: userId, targetUserId });
      return text(`Ownership of ${orgId} transferred to ${targetUserId}.`);
    }
  );

  server.registerTool(
    "invite_organization_member",
    {
      title: "Invite organization member",
      description:
        "Create an invite link for an organization (admin+). Returns the plaintext invite token once — " +
        "share it as {dashboardUrl}/invite/{token}.",
      inputSchema: {
        orgId: z.string(),
        role: z.enum(["admin", "member"]).default("member"),
        invitedEmail: z.string().email().optional(),
        maxUses: z.coerce.number().int().min(1).max(10_000).default(1),
        ttlHours: z.coerce.number().int().min(1).max(24 * 90).default(24 * 7),
      },
    },
    async ({ orgId, role, invitedEmail, maxUses, ttlHours }) => {
      const result = await createOrganizationInvite(env.DB_CONTROL, {
        orgId,
        actingUserId: userId,
        role,
        maxUses,
        ttlHours,
        invitedEmail,
      });
      return text({
        inviteId: result.inviteId,
        inviteToken: result.plainToken,
        note: "Shown once — store it now.",
      });
    }
  );

  server.registerTool(
    "list_pending_invites",
    {
      title: "List pending invites",
      description: "List an organization's active (unexpired, unexhausted) invite links. Admin+.",
      inputSchema: { orgId: z.string() },
    },
    async ({ orgId }) => {
      await requireOrgAdmin(env, userId, orgId);
      const rows = await listPendingInvitesForOrg(env.DB_CONTROL, orgId);
      return text(rows);
    }
  );
}
