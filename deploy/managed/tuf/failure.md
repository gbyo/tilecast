A Tilecast Managed release-signing workflow failed.

Tilecast Managed installations refuse release metadata after the timestamp
role expires (seven days after the last successful online signing). They keep
running the installed release, but cannot update until a fresh timestamp is
published. Fix the workflow the same day.

The procedures are in `deploy/managed/tuf/README.md` in gbyo/tilecast. Add
the release maintainers' usernames to this file when the repository is
created.
