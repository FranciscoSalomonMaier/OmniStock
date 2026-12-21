import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Closes public sign-up. Accounts that already exist are kept as APPROVED;
 * accounts created from now on start as PENDING unless the code says otherwise.
 */
export class AddAccessControl1800000001500 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(
      `ALTER TABLE users ADD COLUMN access_status varchar(16) NOT NULL DEFAULT 'APPROVED'`,
    );
    await q.query(
      `ALTER TABLE users ALTER COLUMN access_status SET DEFAULT 'PENDING'`,
    );
    await q.query(
      `ALTER TABLE users ADD CONSTRAINT "CK_users_access_status" CHECK (access_status IN ('PENDING','APPROVED','BLOCKED'))`,
    );
    await q.query(`CREATE TABLE access_invites (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email varchar(255) NOT NULL CONSTRAINT "UQ_access_invites_email" UNIQUE,
      token_hash varchar(64) NOT NULL CONSTRAINT "UQ_access_invites_token_hash" UNIQUE,
      expires_at timestamptz NOT NULL,
      accepted_at timestamptz,
      invited_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
  }
  async down(q: QueryRunner) {
    // The previous code only knows is_active: keep refused accounts out.
    await q.query(
      `UPDATE users SET is_active=false, refresh_token_hash=NULL WHERE access_status<>'APPROVED'`,
    );
    await q.query(`DROP TABLE access_invites`);
    await q.query(`ALTER TABLE users DROP COLUMN access_status`);
  }
}
