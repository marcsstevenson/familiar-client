-- SPDX-License-Identifier: MIT OR Apache-2.0
CREATE TABLE junk_report_rules (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    target TEXT NOT NULL COLLATE NOCASE,
    phishing INTEGER NOT NULL,
    PRIMARY KEY (account_id, target)
);
