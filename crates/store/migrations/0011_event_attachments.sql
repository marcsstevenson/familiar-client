-- SPDX-License-Identifier: MIT OR Apache-2.0
ALTER TABLE events ADD COLUMN has_attachments INTEGER NOT NULL DEFAULT 0;

-- Refresh existing events on the next sync to populate the new flag.
UPDATE sync_state SET delta_link = NULL WHERE resource LIKE 'events:%';
