import { desc, eq } from "drizzle-orm";
import { users, personalAccessTokens } from "@wana/schema/control-plane";
import { generatePersonalAccessToken, apiKeyHint, hashHex } from "@wana/core";
import { createDb } from "./db";
import { recordAuditEvent } from "./audit";

export async function updateUserDisplayName(d1: D1Database, userId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("名前を入力してください");
  const db = createDb(d1);
  await db.update(users).set({ name: trimmed.slice(0, 80) }).where(eq(users.id, userId));
  await recordAuditEvent(d1, { actorUserId: userId, action: "account.rename", payload: { name: trimmed } });
}

export async function listPersonalAccessTokens(d1: D1Database, userId: string) {
  const db = createDb(d1);
  return db
    .select({
      id: personalAccessTokens.id,
      name: personalAccessTokens.name,
      hint: personalAccessTokens.hint,
      createdAt: personalAccessTokens.createdAt,
      lastUsedAt: personalAccessTokens.lastUsedAt,
      revokedAt: personalAccessTokens.revokedAt,
    })
    .from(personalAccessTokens)
    .where(eq(personalAccessTokens.userId, userId))
    .orderBy(desc(personalAccessTokens.createdAt));
}

/** Issues another personal access token for the caller. Returns the plain token once. */
export async function createPersonalAccessToken(
  d1: D1Database,
  userId: string,
  name: string
): Promise<{ plainToken: string; hint: string }> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("トークン名を入力してください");
  if (trimmed.length > 80) throw new Error("トークン名は80文字以内で入力してください");
  const db = createDb(d1);
  const plainToken = generatePersonalAccessToken();
  const tokenHash = await hashHex(plainToken);
  const hint = apiKeyHint(plainToken);
  await db.insert(personalAccessTokens).values({
    id: `pat_${crypto.randomUUID().replace(/-/g, "")}`,
    userId,
    name: trimmed,
    tokenHash,
    hint,
    createdAt: new Date(),
  });
  await recordAuditEvent(d1, { actorUserId: userId, action: "pat.create", payload: { name: trimmed, hint } });
  return { plainToken, hint };
}
