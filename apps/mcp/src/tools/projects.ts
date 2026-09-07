import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Env } from "../types";
import { listProjectsForUser } from "../data/access";
import {
  createProjectWithApiKey,
  issueApiKeyForProject,
  listApiKeysForProject,
  setApiKeyActive,
  updateProjectQuota,
} from "../data/projects";
import { text } from "./shared";

export function registerProjectTools(server: McpServer, env: Env, userId: string): void {
  server.registerTool(
    "list_projects",
    {
      title: "List projects",
      description:
        "List every Wana project the caller can access, across all of their organizations.",
    },
    async () => {
      const rows = await listProjectsForUser(env.DB_CONTROL, userId);
      return text(
        rows.map((r) => ({
          projectId: r.id,
          projectName: r.name,
          orgSlug: r.orgSlug,
          orgName: r.orgName,
        }))
      );
    }
  );

  server.registerTool(
    "create_project",
    {
      title: "Create project",
      description:
        "Create a new project in an organization (admin+). Returns a DSN API key — shown once, save it.",
      inputSchema: {
        orgId: z.string().describe("Organization id (see list_organizations)"),
        name: z.string().min(1).describe("Display name"),
        projectId: z
          .string()
          .optional()
          .describe("Optional slug id (2-64 chars: letters/digits/_/-/.). Auto-generated if omitted."),
      },
    },
    async ({ orgId, name, projectId }) => {
      const result = await createProjectWithApiKey(env.DB_CONTROL, env, {
        orgId,
        name,
        projectId,
        actingUserId: userId,
      });
      return text({
        projectId: result.projectId,
        externalId: result.externalId,
        dsnApiKey: result.plainKey,
        dsnApiKeyHint: result.hint,
        note: "The DSN API key is shown once here and never retrievable again — store it now.",
      });
    }
  );

  server.registerTool(
    "update_project_settings",
    {
      title: "Update project settings",
      description: "Update a project's event retention window and monthly event quota (admin+).",
      inputSchema: {
        projectId: z.string(),
        retentionDays: z.coerce.number().int().min(1).max(365).describe("Retention window in days (1-365)"),
        maxEventsPerMonth: z
          .coerce.number()
          .int()
          .positive()
          .nullable()
          .describe("Monthly event cap, or null for unlimited"),
      },
    },
    async ({ projectId, retentionDays, maxEventsPerMonth }) => {
      await updateProjectQuota(env.DB_CONTROL, {
        projectId,
        actingUserId: userId,
        retentionDays,
        maxEventsPerMonth,
      });
      return text(`Project ${projectId} settings updated.`);
    }
  );

  server.registerTool(
    "list_project_api_keys",
    {
      title: "List project API keys",
      description: "List a project's DSN API keys (hints only, never the key itself).",
      inputSchema: { projectId: z.string() },
    },
    async ({ projectId }) => {
      const rows = await listApiKeysForProject(env.DB_CONTROL, projectId, userId);
      return text(rows);
    }
  );

  server.registerTool(
    "issue_project_api_key",
    {
      title: "Issue project API key",
      description: "Issue an additional DSN API key for a project (admin+). Returns the plaintext key once.",
      inputSchema: { projectId: z.string() },
    },
    async ({ projectId }) => {
      const { plainKey, hint } = await issueApiKeyForProject(env.DB_CONTROL, projectId, userId);
      return text({ dsnApiKey: plainKey, hint, note: "Shown once — store it now." });
    }
  );

  server.registerTool(
    "set_api_key_active",
    {
      title: "Enable/disable project API key",
      description: "Enable or disable (not delete) one of a project's DSN API keys (admin+).",
      inputSchema: {
        projectId: z.string(),
        keyId: z.string(),
        isActive: z.boolean(),
      },
    },
    async ({ projectId, keyId, isActive }) => {
      await setApiKeyActive(env.DB_CONTROL, projectId, keyId, isActive, userId);
      return text(`API key ${keyId} ${isActive ? "enabled" : "disabled"}.`);
    }
  );
}
