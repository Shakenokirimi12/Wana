import type { ProjectDataStore } from "@wana/worker/project-store";

export interface Env {
  DB_CONTROL: D1Database;
  PAYLOAD_STORAGE: R2Bucket;
  PROJECT_DO: DurableObjectNamespace<ProjectDataStore>;
  /** Public URL of this Worker, echoed back in tool responses. */
  MCP_PUBLIC_URL?: string;
  /**
   * KEK for sealing webhook signing secrets (notification endpoints).
   * Must be the SAME value already set on wana-worker/wana-dashboard —
   * `wrangler secret put WEBHOOK_KEK_V1 --name wana-mcp`. Endpoint
   * create/rotate for kind="webhook" fails clearly until this is set.
   */
  WEBHOOK_KEK_V1?: string;
}

declare module "hono" {
  interface ContextVariableMap {
    /** Control-plane user id resolved from the request's PAT. */
    userId: string;
  }
}
