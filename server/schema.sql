CREATE TABLE IF NOT EXISTS flights (
  id TEXT PRIMARY KEY,
  aircraft_id TEXT NOT NULL,
  origin_id TEXT NOT NULL,
  destination_id TEXT NOT NULL,
  departs_at TEXT NOT NULL,
  arrives_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'cancelled')),
  version INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS flights_aircraft_departure
  ON flights (aircraft_id, departs_at);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  request_body TEXT NOT NULL,
  flight_id TEXT NOT NULL,
  FOREIGN KEY (flight_id) REFERENCES flights(id)
);
