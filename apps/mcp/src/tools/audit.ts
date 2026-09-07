import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Env } from "../types";
import { listAuditEventsForOrg } from "../data/audit";
import { getOrgMembership, orgRoleAtLeast } from "../data/orgs";
import { text } from "./shared";

export function registerAuditTools(server: McpServer, env: Env, userId: string): void {
  server.registerTool(
    "list_audit_events",
    {
      title: "List audit events",
      description: "List an organization's recent audit log entries (org/project/member/notification changes). Admin+.",
      inputSchema: { orgId: z.string(), limit: z.coerce.number().int().min(1).max(200).default(50) },
    },
    async ({ orgId, limit }) => {
      // Matches apps/dashboard/app/routes/settings/team/[slug].tsx, which
      // only fetches the audit log for canAdmin — a plain member sees none
      // of it there, so this tool holds the same line.
      const role = await getOrgMembership(env.DB_CONTROL, userId, orgId);
      if (!role || !orgRoleAtLeast(role, "admin")) {
        throw new Error(`Organization "${orgId}" was not found, or you don't have admin access to it.`);
      }
      return text(await listAuditEventsForOrg(env.DB_CONTROL, orgId, limit));
    }
  );
}
