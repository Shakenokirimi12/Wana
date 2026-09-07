import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Env } from "../types";
import {
  createEndpoint,
  createRule,
  listEndpoints,
  listRecentDeliveries,
  listRules,
  rotateEndpointSecret,
  updateEndpoint,
  updateRule,
} from "../data/notifications";
import { getProjectRoleForUser } from "../data/access";
import { orgRoleAtLeast } from "../data/orgs";
import { text } from "./shared";

/**
 * `listEndpoints`/`listRules`/`listRecentDeliveries` have no internal check
 * (same as their dashboard originals — the calling route enforces it, see
 * apps/dashboard/app/routes/p/notifications.tsx). A Slack/Discord
 * endpoint's `target` IS its bearer webhook URL, so an unguarded list call
 * would let any caller with a valid PAT read another org's notification
 * config by guessing/enumerating projectId.
 */
async function requireProjectAdmin(env: Env, userId: string, projectId: string): Promise<void> {
  const role = await getProjectRoleForUser(env.DB_CONTROL, userId, projectId);
  if (!role || !orgRoleAtLeast(role, "admin")) {
    throw new Error(`Project "${projectId}" was not found, or you don't have admin access to it.`);
  }
}

export function registerNotificationTools(server: McpServer, env: Env, userId: string): void {
  server.registerTool(
    "list_notification_endpoints",
    {
      title: "List notification endpoints",
      description: "List a project's notification endpoints (webhook/email/Slack/Discord).",
      inputSchema: { projectId: z.string() },
    },
    async ({ projectId }) => {
      await requireProjectAdmin(env, userId, projectId);
      return text(await listEndpoints(env.DB_CONTROL, projectId));
    }
  );

  server.registerTool(
    "create_notification_endpoint",
    {
      title: "Create notification endpoint",
      description:
        "Create a notification endpoint (admin+). kind=webhook returns a plaintext HMAC signing secret " +
        "once (needs WEBHOOK_KEK_V1 configured on the server); kind=email/slack/discord has no separate secret.",
      inputSchema: {
        projectId: z.string(),
        name: z.string().min(1),
        kind: z.enum(["webhook", "email", "slack", "discord"]).default("webhook"),
        target: z
          .string()
          .describe("Webhook/Slack/Discord URL, or an email address for kind=email"),
        discordThreadId: z.string().optional().describe("Discord snowflake to route into a thread (kind=discord only)"),
      },
    },
    async ({ projectId, name, kind, target, discordThreadId }) => {
      const result = await createEndpoint(env.DB_CONTROL, env, {
        projectId,
        actingUserId: userId,
        name,
        kind,
        target,
        config: discordThreadId ? { threadId: discordThreadId } : null,
      });
      return text({
        endpointId: result.id,
        webhookSecret: result.plainSecret,
        note: result.plainSecret ? "Shown once — store it now." : undefined,
      });
    }
  );

  server.registerTool(
    "update_notification_endpoint",
    {
      title: "Update notification endpoint",
      description: "Rename, retarget, or enable/disable a notification endpoint (admin+). Not delete.",
      inputSchema: {
        projectId: z.string(),
        endpointId: z.string(),
        name: z.string().min(1).optional(),
        target: z.string().optional(),
        isActive: z.boolean().optional(),
      },
    },
    async ({ projectId, endpointId, name, target, isActive }) => {
      await updateEndpoint(env.DB_CONTROL, { projectId, actingUserId: userId, endpointId, name, target, isActive });
      return text(`Endpoint ${endpointId} updated.`);
    }
  );

  server.registerTool(
    "rotate_notification_endpoint_secret",
    {
      title: "Rotate webhook signing secret",
      description:
        "Rotate a webhook endpoint's HMAC signing secret (admin+; kind=webhook only). Returns the new " +
        "plaintext secret once. Needs WEBHOOK_KEK_V1 configured on the server.",
      inputSchema: { projectId: z.string(), endpointId: z.string() },
    },
    async ({ projectId, endpointId }) => {
      const { plainSecret } = await rotateEndpointSecret(env.DB_CONTROL, env, {
        projectId,
        actingUserId: userId,
        endpointId,
      });
      return text({ webhookSecret: plainSecret, note: "Shown once — store it now." });
    }
  );

  server.registerTool(
    "list_notification_rules",
    {
      title: "List notification rules",
      description: "List a project's notification rules (which endpoint fires on which issue event).",
      inputSchema: { projectId: z.string() },
    },
    async ({ projectId }) => {
      await requireProjectAdmin(env, userId, projectId);
      return text(await listRules(env.DB_CONTROL, projectId));
    }
  );

  server.registerTool(
    "create_notification_rule",
    {
      title: "Create notification rule",
      description: "Create a rule wiring an endpoint to fire on issue-created/resolved/regressed/spike (admin+).",
      inputSchema: {
        projectId: z.string(),
        endpointId: z.string(),
        name: z.string().min(1),
        onIssueCreated: z.boolean().default(false),
        onIssueResolved: z.boolean().default(false),
        onIssueRegressed: z.boolean().default(false),
        onSpike: z.boolean().default(false),
        filterQuery: z.string().optional().describe("Sentry-style filter, e.g. is:unresolved level:error"),
        minIntervalSeconds: z.coerce.number().int().min(0).max(3600).default(60),
      },
    },
    async (input) => {
      const { projectId, ...rest } = input;
      const ruleId = await createRule(env.DB_CONTROL, { projectId, actingUserId: userId, ...rest });
      return text({ ruleId });
    }
  );

  server.registerTool(
    "update_notification_rule",
    {
      title: "Update notification rule",
      description: "Enable or disable a notification rule (admin+). Not delete.",
      inputSchema: { projectId: z.string(), ruleId: z.string(), isActive: z.boolean() },
    },
    async ({ projectId, ruleId, isActive }) => {
      await updateRule(env.DB_CONTROL, { projectId, actingUserId: userId, ruleId, isActive });
      return text(`Rule ${ruleId} ${isActive ? "enabled" : "disabled"}.`);
    }
  );

  server.registerTool(
    "list_notification_deliveries",
    {
      title: "List notification deliveries",
      description: "List a project's recent notification delivery attempts and their outcomes.",
      inputSchema: { projectId: z.string(), limit: z.coerce.number().int().min(1).max(100).default(30) },
    },
    async ({ projectId, limit }) => {
      await requireProjectAdmin(env, userId, projectId);
      return text(await listRecentDeliveries(env.DB_CONTROL, projectId, limit));
    }
  );
}
