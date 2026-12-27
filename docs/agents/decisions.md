# MVP build decisions

Running log for the Phase 3 to 6 build. Newest entries go at the end of each section.

## Owner decisions (2026-12-28)

- The MVP ends at Phase 6. Phases 7 and 8 are out of scope.
- From Phase 3 onward, no release-candidate environment is required. Local automated checks are the
  acceptance gate, and the owner tests by hand later. This supersedes the release-candidate
  requirements in `phase_3_docs/`.
- Sub-agents build, review, and maintain the knowledge base. The lead agent decides open questions
  and records them here.

## Working rules

- All work stays on the local branch `feat/mvp-phases-3-6`. Nothing is pushed, merged, or deployed.
- Only the lead agent commits. Commits follow Conventional Commits.
- Never tick a checklist item without a passing test or a named code reference.
- Never weaken or delete a test to make a check pass.

## Lead decisions

| Date | Decision | Reason |
| --- | --- | --- |

## Hand-test list for the owner

## Known gaps
