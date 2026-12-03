ALTER TABLE payments
  ADD COLUMN membership_pending TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN scheduled_weekly_limit TINYINT UNSIGNED NULL,
  ADD INDEX idx_payments_pending_membership (member_id, membership_pending, start_date);
