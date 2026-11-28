import "server-only";

import { MAX_SHARES_PER_PROJECT } from "@/lib/services/limits";
import { ADVISORY_LOCK, query, withTransaction } from "@/lib/services/db";

/**
 * Project shares (db/migrations/014_project_shares.sql) — who a hosted project
 * is shared with, read-only, by GitHub account.
 *
 * NO AUTHORIZATION HERE. Every function trusts its caller to have proven that
 * the requester owns the project; the share-management route does that before
 * it calls in. A share is keyed on GitHub's numeric account id (as text), never
 * the login, so a rename on GitHub cannot move or break it.
 */

export interface ProjectShare {
  /** GitHub's numeric account id, as text — the same value as accounts."providerAccountId". */
  providerAccountId: string;
  /** The login as typed/returned at invite time, kept for display only. */
  login: string;
  createdAt: string;
}

export type AddShareResult =
  | { ok: true; share: ProjectShare; created: boolean }
  | { ok: false; reason: "share_limit" };

interface ShareRow {
  provider_account_id: string;
  login: string;
  created_at: Date | string;
}

function toShare(row: ShareRow): ProjectShare {
  return {
    providerAccountId: row.provider_account_id,
    login: row.login,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

/** Every share of a project, oldest first. */
export async function listShares(projectId: string): Promise<ProjectShare[]> {
  const { rows } = await query<ShareRow>(
    `select provider_account_id, login, created_at
       from project_shares
      where project_id = $1 and provider = 'github'
      order by created_at, provider_account_id`,
    [projectId],
  );
  return rows.map(toShare);
}

/**
 * Share a project with a GitHub account. Idempotent: sharing again with the
 * same account returns the existing row (`created: false`) and leaves its login
 * and inviter alone. The cap is checked only when a row would be inserted, so
 * re-inviting someone at the cap still succeeds.
 *
 * The invite runs in a transaction that first takes a per-project advisory
 * lock, so invites for one project are serialized: under READ COMMITTED two
 * concurrent statements could both count 24 and both insert, ending at 26. The
 * lock (not `for update`) follows the codebase's count-then-write convention,
 * see ADVISORY_LOCK in lib/services/db.ts.
 */
export async function addShare(input: {
  projectId: string;
  providerAccountId: string;
  login: string;
  invitedBy: number;
}): Promise<AddShareResult> {
  return withTransaction(async (client) => {
    await client.query(`select pg_advisory_xact_lock($1::int, hashtext($2))`, [
      ADVISORY_LOCK.graphShares,
      input.projectId,
    ]);

    const inserted = await client.query<ShareRow>(
      `insert into project_shares (project_id, provider, provider_account_id, login, invited_by)
       select $1, 'github', $2, $3, $4
        where (select count(*) from project_shares where project_id = $1 and provider = 'github') < $5
       on conflict (project_id, provider, provider_account_id) do nothing
       returning provider_account_id, login, created_at`,
      [input.projectId, input.providerAccountId, input.login, input.invitedBy, MAX_SHARES_PER_PROJECT],
    );
    if (inserted.rows[0]) return { ok: true, share: toShare(inserted.rows[0]), created: true } as const;

    // Nothing inserted: either the account was already shared (idempotent hit)
    // or the project is at its cap.
    const existing = await client.query<ShareRow>(
      `select provider_account_id, login, created_at
         from project_shares
        where project_id = $1 and provider = 'github' and provider_account_id = $2`,
      [input.projectId, input.providerAccountId],
    );
    if (existing.rows[0]) return { ok: true, share: toShare(existing.rows[0]), created: false } as const;
    return { ok: false, reason: "share_limit" } as const;
  });
}

/** Revoke a share. True when a row was removed, false when there was none. */
export async function removeShare(projectId: string, providerAccountId: string): Promise<boolean> {
  const { rowCount } = await query(
    `delete from project_shares
      where project_id = $1 and provider = 'github' and provider_account_id = $2`,
    [projectId, providerAccountId],
  );
  return (rowCount ?? 0) > 0;
}
