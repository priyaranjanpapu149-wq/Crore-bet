INSERT INTO "settings" ("key", "value", "updatedAt") VALUES
  ('rate_single', '10', CURRENT_TIMESTAMP),
  ('rate_jodi', '100', CURRENT_TIMESTAMP),
  ('rate_red_bracket', '100', CURRENT_TIMESTAMP),
  ('rate_singlepatti', '160', CURRENT_TIMESTAMP),
  ('rate_doublepatti', '320', CURRENT_TIMESTAMP),
  ('rate_triplepatti', '1000', CURRENT_TIMESTAMP),
  ('rate_halfsangam', '1200', CURRENT_TIMESTAMP),
  ('rate_fullsangam', '12000', CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO UPDATE
SET "value" = EXCLUDED."value", "updatedAt" = EXCLUDED."updatedAt"
WHERE "settings"."value" IS DISTINCT FROM EXCLUDED."value";
