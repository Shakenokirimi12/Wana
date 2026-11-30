# @wana/mcp

Remote MCP server for Wana. Lets AI agents (Claude Code, claude.ai custom connectors, etc.)
search and act on error issues over the network via the
[MCP Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http).

## Auth

Bearer-token auth using **personal access tokens**, issued from the dashboard at
`/settings/tokens`. A token carries no scopes of its own — a request authenticated with
one can reach exactly the orgs/projects that user can already see in the dashboard
(checked per-tool via `organization_members`).

```
POST /mcp
Authorization: Bearer wana_pat_...
```

There is no OAuth flow — add the server as a custom MCP connector with a static bearer
token header (Claude Code: `claude mcp add --transport http wana <url>/mcp --header
"Authorization: Bearer <token>"`).

## Tools

31 tools, covering every dashboard operation except deletion (no `delete_*`/`remove_*`/
`revoke_invite`/`revoke_pat` — disabling something via an `isActive`/`revoked` flag is in
scope, hard-deleting a row is not).

| Domain | Tools |
|---|---|
| Issues | `search_issues`, `get_issue`, `update_issue_status`, `assign_issue`, `add_issue_comment` |
| Projects | `list_projects`, `create_project`, `update_project_settings`, `list_project_api_keys`, `issue_project_api_key`, `set_api_key_active` |
| Organizations | `list_organizations`, `create_organization`, `update_organization`, `list_organization_members`, `update_member_role`, `transfer_organization_ownership`, `invite_organization_member`, `list_pending_invites` |
| Notifications | `list_notification_endpoints`, `create_notification_endpoint`, `update_notification_endpoint`, `rotate_notification_endpoint_secret`, `list_notification_rules`, `create_notification_rule`, `update_notification_rule`, `list_notification_deliveries` |
| Audit | `list_audit_events` |
| Account (self) | `update_display_name`, `list_personal_access_tokens`, `create_personal_access_token` |

Frame data in `get_issue` is **not** dSYM-symbolicated (that merge lives in the dashboard
route only) — good enough for JS/TS stacks; native (iOS/Android) frames come back as raw
addresses. `get_issue` also returns each event's `breadcrumbs` (log trail) and `extra`
(app-supplied context), and `eventLimit` (default 1, max 10) can pull more than the latest
occurrence.

Tools that return a plaintext secret (DSN API key, invite token, webhook signing secret,
personal access token) do so **once**, in the tool result — there's no second way to
retrieve it, same as the dashboard's own reveal-once UI.

`create_notification_endpoint`/`rotate_notification_endpoint_secret` for `kind="webhook"`
need `WEBHOOK_KEK_V1` set on this Worker (`wrangler secret put WEBHOOK_KEK_V1 --name
wana-mcp`) — same value already used by `wana-worker`/`wana-dashboard`. Until set, those two
calls fail with a clear error; every other tool works regardless.

## Dev

```bash
pnpm --filter @wana/mcp dev   # http://127.0.0.1:8791
```

Needs the same `DB_CONTROL` D1 (apply `packages/schema/migrations/*`) and a running
`wana-worker` (for the cross-Worker `PROJECT_DO` binding) as the dashboard — see the repo
root README's local-dev section. Not currently wired into `pnpm preview` /
`scripts/preview-stack.sh`.

## Deploy

```bash
pnpm --filter @wana/mcp deploy
```

Set `vars.MCP_PUBLIC_URL` in `wrangler.jsonc` to the Worker's public URL (custom domain or
`*.workers.dev`) once provisioned — it's only used to echo the endpoint back on the
dashboard's tokens page, not for routing.
