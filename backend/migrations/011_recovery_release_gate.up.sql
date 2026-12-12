ALTER TABLE recovery_quarantines ADD COLUMN release_event_id uuid REFERENCES recovery_case_events(id);
CREATE FUNCTION recovery_card_visible(owner_id uuid, target_card_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM recovery_quarantines q
    WHERE q.user_id=owner_id AND q.card_id=target_card_id
      AND (q.resolved_at IS NULL OR q.release_event_id IS NULL
        OR NOT EXISTS (SELECT 1 FROM recovery_case_outbox o WHERE o.event_id=q.release_event_id AND o.delivered_at IS NOT NULL))
  );
$$;
