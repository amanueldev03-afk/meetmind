import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { auditLogs } from '../db/schema/audit.schema.js';
import { groupMemberships, groupMembershipVerificationStates } from '../db/schema/users.schema.js';

export type GroupMembershipVerificationResult =
  | 'member'
  | 'not_member'
  | 'changed'
  | 'unavailable';

interface MembershipRemovalAudit {
  actorId: string;
  meetingId: string;
  telegramUserId: string;
}

async function getMembershipVersion(groupId: string, userId: string): Promise<number> {
  await db
    .insert(groupMembershipVerificationStates)
    .values({ groupId, userId })
    .onConflictDoNothing();

  const [state] = await db
    .select({ version: groupMembershipVerificationStates.version })
    .from(groupMembershipVerificationStates)
    .where(
      and(
        eq(groupMembershipVerificationStates.groupId, groupId),
        eq(groupMembershipVerificationStates.userId, userId),
      ),
    )
    .limit(1);

  if (!state) {
    throw new Error('Could not load the Telegram membership verification state.');
  }
  return state.version;
}

async function recordVerifiedMembership(
  groupId: string,
  userId: string,
  expectedVersion: number,
): Promise<boolean> {
  const result = await db.execute<{ user_id: string }>(sql`
    WITH next_version AS (
      UPDATE ${groupMembershipVerificationStates}
      SET version = version + 1, updated_at = clock_timestamp()
      WHERE
        group_id = ${groupId}::uuid
        AND user_id = ${userId}::uuid
        AND version = ${expectedVersion}
      RETURNING group_id, user_id
    )
    INSERT INTO ${groupMemberships} (group_id, user_id, role)
    SELECT group_id, user_id, 'MEMBER'
    FROM next_version
    ON CONFLICT (group_id, user_id)
    DO UPDATE SET
      last_verified_at = clock_timestamp(),
      membership_version = ${groupMemberships.membershipVersion} + 1
    RETURNING user_id
  `);

  return result.rows.length > 0;
}

async function removeVerifiedMembership(
  groupId: string,
  userId: string,
  expectedVersion: number,
  audit?: MembershipRemovalAudit,
): Promise<{ verified: boolean; removed: boolean }> {
  const auditCte = audit
    ? sql`,
    audit AS (
      INSERT INTO ${auditLogs} ("group_id", "actor_id", "action", "metadata")
      SELECT
        group_id,
        ${audit.actorId}::uuid,
        'ACCESS_DENIED_NOT_MEMBER',
        jsonb_build_object(
          'meetingId', ${audit.meetingId}::uuid,
          'telegramUserId', ${audit.telegramUserId}::text
        )
      FROM deleted
      RETURNING "id"
    )`
    : sql``;

  const result = await db.execute<{ verified: boolean; removed: boolean }>(sql`
    WITH next_version AS (
      UPDATE ${groupMembershipVerificationStates}
      SET version = version + 1, updated_at = clock_timestamp()
      WHERE
        group_id = ${groupId}::uuid
        AND user_id = ${userId}::uuid
        AND version = ${expectedVersion}
      RETURNING group_id, user_id
    ),
    deleted AS (
      DELETE FROM ${groupMemberships} AS membership
      USING next_version
      WHERE
        membership.group_id = next_version.group_id
        AND membership.user_id = next_version.user_id
      RETURNING membership.group_id AS group_id, membership.user_id
    )
    ${auditCte}
    SELECT
      EXISTS (SELECT 1 FROM next_version) AS verified,
      EXISTS (SELECT 1 FROM deleted) AS removed
  `);

  return result.rows[0] ?? { verified: false, removed: false };
}

export async function recordTelegramMembershipEvent(
  groupId: string,
  userId: string,
  role: 'OWNER' | 'MANAGER' | 'MEMBER' = 'MEMBER',
): Promise<void> {
  await db.execute(sql`
    WITH next_version AS (
      INSERT INTO ${groupMembershipVerificationStates} (group_id, user_id, version)
      VALUES (${groupId}::uuid, ${userId}::uuid, 1)
      ON CONFLICT (group_id, user_id)
      DO UPDATE SET
        version = ${groupMembershipVerificationStates.version} + 1,
        updated_at = clock_timestamp()
      RETURNING group_id, user_id
    )
    INSERT INTO ${groupMemberships} (group_id, user_id, role)
    SELECT group_id, user_id, ${role}::group_role
    FROM next_version
    ON CONFLICT (group_id, user_id)
    DO UPDATE SET
      role = CASE
        WHEN ${role}::text = 'OWNER' THEN 'OWNER'::group_role
        ELSE ${groupMemberships.role}
      END,
      last_verified_at = clock_timestamp(),
      membership_version = ${groupMemberships.membershipVersion} + 1
  `);
}

export async function recordTelegramMembershipDeparture(
  groupId: string,
  userId: string,
): Promise<void> {
  await db.execute(sql`
    WITH next_version AS (
      INSERT INTO ${groupMembershipVerificationStates} (group_id, user_id, version)
      VALUES (${groupId}::uuid, ${userId}::uuid, 1)
      ON CONFLICT (group_id, user_id)
      DO UPDATE SET
        version = ${groupMembershipVerificationStates.version} + 1,
        updated_at = clock_timestamp()
      RETURNING group_id, user_id
    )
    DELETE FROM ${groupMemberships} AS membership
    USING next_version
    WHERE
      membership.group_id = next_version.group_id
      AND membership.user_id = next_version.user_id
  `);
}

export async function verifyAndUpdateGroupMembership(
  groupId: string,
  userId: string,
  verify: () => Promise<boolean | undefined>,
  audit?: MembershipRemovalAudit,
): Promise<{ status: GroupMembershipVerificationResult; removed?: boolean }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const observedVersion = await getMembershipVersion(groupId, userId);
    const isMember = await verify();
    if (isMember === undefined) {
      return { status: 'unavailable' };
    }

    if (isMember) {
      if (await recordVerifiedMembership(groupId, userId, observedVersion)) {
        return { status: 'member' };
      }
    } else {
      const result = await removeVerifiedMembership(groupId, userId, observedVersion, audit);
      if (result.verified) {
        return { status: 'not_member', removed: result.removed };
      }
    }
  }

  return { status: 'changed' };
}
