import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Env } from "../types";
import { registerIssueTools } from "./issues";
import { registerProjectTools } from "./projects";
import { registerOrgTools } from "./orgs";
import { registerNotificationTools } from "./notifications";
import { registerAuditTools } from "./audit";
import { registerAccountTools } from "./account";

/** Registers every Wana tool on a fresh per-request `McpServer` instance. */
export function registerTools(server: McpServer, env: Env, userId: string): void {
  registerProjectTools(server, env, userId);
  registerIssueTools(server, env, userId);
  registerOrgTools(server, env, userId);
  registerNotificationTools(server, env, userId);
  registerAuditTools(server, env, userId);
  registerAccountTools(server, env, userId);
}
