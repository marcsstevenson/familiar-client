// SPDX-License-Identifier: MIT OR Apache-2.0
//! Account-scoped rules for reporting matching messages as they arrive in Junk.
use crate::CommandError;
use crate::ops::{self, Report, SubmitParams, WriteRequest};
use familiar_store::{AccountId, MessageId, WriteTx};

fn domain_target(address: &str) -> Option<&str> {
    let (local, domain) = address.split_once('@')?;
    if local.is_empty()
        || !domain.contains('.')
        || domain.split('.').any(str::is_empty)
        || address
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || "<>,;".contains(c))
        || domain.contains('@')
    {
        return None;
    }
    Some(&address[local.len()..])
}

pub(crate) fn validate_target(
    address: &str,
    target: &str,
    report: Report,
) -> Result<(), CommandError> {
    let address = address.trim();
    let domain = domain_target(address)
        .ok_or_else(|| CommandError::usage("message has no single From address"))?;
    if report == Report::NotJunk {
        return Err(CommandError::usage(
            "choose junk or phishing for a permanent report",
        ));
    }
    if target.eq_ignore_ascii_case(address) {
        return Ok(());
    }
    if !target.eq_ignore_ascii_case(domain) {
        return Err(CommandError::usage(
            "the rule must match the message's From address or its exact @domain",
        ));
    }
    if include_str!("shared-mail-domains.txt")
        .lines()
        .any(|d| domain[1..].eq_ignore_ascii_case(d))
    {
        return Err(CommandError::usage(
            "choose an exact address for this shared email domain",
        ));
    }
    Ok(())
}

/// Both providers call this inside their header transaction, after assigning the Junk folder.
pub fn apply_rule(
    tx: &WriteTx<'_>,
    account: AccountId,
    id: MessageId,
    from: &str,
) -> familiar_store::Result<()> {
    let address = from.trim();
    let Some(domain) = domain_target(address) else {
        return Ok(());
    };
    let Some(phishing) = tx.junk_rule(account, address, domain)? else {
        return Ok(());
    };
    let request = WriteRequest::Report {
        messages: vec![id.0],
        report: if phishing {
            Report::Phishing
        } else {
            Report::Junk
        },
        remember: None,
    };
    ops::submit(
        tx,
        &SubmitParams {
            request,
            source: "junk-rule".into(),
            dry_run: false,
        },
        &Default::default(),
    )
    .map_err(|e| familiar_store::Error::JunkReport(id.0, e.to_string()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confirms_only_the_displayed_sender_or_its_exact_non_shared_domain() {
        for domain in [
            "Gmail.com",
            "LiVe.COM",
            "outlook.com",
            "hotmail.co.uk",
            "xtra.co.nz",
        ] {
            let address = format!("sender@{domain}");
            assert!(validate_target(&address, &address, Report::Phishing).is_ok());
            assert!(validate_target(&address, &format!("@{domain}"), Report::Junk).is_err());
        }
        let sender = "one@news.example.com";
        assert!(validate_target(sender, "@NEWS.EXAMPLE.COM", Report::Junk).is_ok());
        for target in ["@example.com", "two@news.example.com", "@", ""] {
            assert!(validate_target(sender, target, Report::Junk).is_err());
        }
        assert!(validate_target(sender, sender, Report::NotJunk).is_err());
        assert!(validate_target("no address", "no address", Report::Junk).is_err());
    }
}
