CREATE TABLE recovery_duty_alerts (
  id uuid PRIMARY KEY,
  channel text NOT NULL CHECK (channel IN ('deletion_outbox','case_outbox')),
  event_id uuid NOT NULL,
  alerted_at timestamptz NOT NULL,
  acknowledged_at timestamptz,
  acknowledged_by text,
  incident_at timestamptz,
  last_status text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(channel,event_id),
  CHECK (acknowledged_at IS NULL OR acknowledged_at>=alerted_at),
  CHECK (incident_at IS NULL OR incident_at>=alerted_at)
);
CREATE INDEX recovery_duty_alerts_open_idx ON recovery_duty_alerts(channel,alerted_at) WHERE incident_at IS NULL;
