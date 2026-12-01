# Security policy

Inner Thoughts reads private coding-agent sessions, so we take security and
privacy problems seriously.

## Supported versions

Only the latest version published to npm (`inner-thoughts`) receives security
fixes.

## Reporting a vulnerability

**Do not open a public issue.** Report it privately in one of these ways:

- GitHub: use [Report a vulnerability](https://github.com/AtomicBuild/inner-thoughts/security/advisories/new)
  in the Security tab of the repository.
- E-mail: amit@atomicbuild.com, with `[inner-thoughts security]` in the subject.

Please include:

- the version or commit you tested;
- what the problem is and what an attacker could do with it;
- steps to reproduce, or a proof of concept.

We will confirm we received your report within 5 business days, keep you
updated while we work on a fix, and credit you in the release notes if you
want.

## What we consider in scope

- Secrets or private data stored without redaction.
- Data sent outside the machine without the user's consent, or not logged in
  `~/.inner-thoughts/outbound/`.
- The local server answering requests from other origins or hosts, or other
  web pages being able to read the journal or change settings.
- The CLI, hook or Claude Code mod running unexpected commands, or writing
  outside `~/.inner-thoughts/` and the files the user approved
  (`~/.claude/settings.json`).

Problems in Claude Code, Codex or other third-party tools should be reported
to their maintainers.
