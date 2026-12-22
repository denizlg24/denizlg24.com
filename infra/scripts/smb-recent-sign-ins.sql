-- Read-only. SMB devices that authenticated in the last 30 days (plan 040 S1):
-- each row is a person to tell before Samba goes. An empty result clears S1.
--
--   docker exec -i deniz-cloud-postgres-1 psql -U admin -d denizcloud \
--     -v ON_ERROR_STOP=1 < infra/scripts/smb-recent-sign-ins.sql
--
-- Revoked credentials are included on purpose: a device that signed in
-- recently and was then revoked still belongs to someone who may rely on it.
-- Run it before the S6 migration, which drops the table.
BEGIN READ ONLY;

SELECT
  u.username,
  c.device_name,
  c.platform,
  c.principal,
  c.last_authenticated_at,
  c.last_authenticated_from,
  c.revoked_at,
  c.expires_at
FROM smb_credentials AS c
JOIN users AS u ON u.id = c.user_id
WHERE c.last_authenticated_at >= now() - interval '30 days'
ORDER BY c.last_authenticated_at DESC;

COMMIT;
