import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Env } from "../types";
import { createPersonalAccessToken, listPersonalAccessTokens, updateUserDisplayName } from "../data/account";
import { text } from "./shared";

export function registerAccountTools(server: McpServer, env: Env, userId: string): void {
  server.registerTool(
    "update_display_name",
    {
      title: "Update display name",
      description: "Change the caller's own display name.",
      inputSchema: { name: z.string().min(1).max(80) },
    },
    async ({ name }) => {
      await updateUserDisplayName(env.DB_CONTROL, userId, name);
      return text(`Display name updated to "${name}".`);
    }
  );

  server.registerTool(
    "list_personal_access_tokens",
    {
      title: "List personal access tokens",
      description: "List the caller's own personal access tokens (hints only, never the token itself).",
    },
    async () => text(await listPersonalAccessTokens(env.DB_CONTROL, userId))
  );

  server.registerTool(
    "create_personal_access_token",
    {
      title: "Create personal access token",
      description:
        "Issue another personal access token for the caller (e.g. for a second MCP client). " +
        "Returns the plaintext token once.",
      inputSchema: { name: z.string().min(1).max(80) },
    },
    async ({ name }) => {
      const { plainToken, hint } = await createPersonalAccessToken(env.DB_CONTROL, userId, name);
      return text({ token: plainToken, hint, note: "Shown once — store it now." });
    }
  );
}
