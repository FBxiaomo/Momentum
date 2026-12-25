# Offline merge workbench evidence

Run from the existing Momentum checkout with its installed dependencies:

    node scripts/git-history-qa/merge-evidence.mjs

The runner creates a new disposable repository and an isolated Electron profile in the OS temporary directory. It renders the production composer toolbar, history graph, merge reviewer, guide and management menu with the application stylesheet, real preload and real Git services. Branch mutations apply only to the disposable repository. The window is hidden for screenshots; external HTTP(S), new windows and model calls are not used. No dependency, credential, release, or live project is needed.

Coverage:
- Graph guide; local source/target and read-only preflight.
- Two divergent branches with a real content conflict. Close/resume, resolve in the editor, inspect the final patch, run a Git diff check, then confirm.
- Correct two-parent ancestry, source retained, clean target, no ref move before confirmation.
- Fast-forward to an existing OID versus an explicitly requested merge commit for a fast-forwardable pair.
- Pinned result navigation; branch and external workspace handoff to management without deleting either.
- Dark 1280×850 and compact 590×760 layouts, horizontal overflow assertion, screenshot capture and no unexpected renderer console errors.

The printed output directory contains PNGs, progress log and report.json with the actual OIDs. A successful run removes its generated JS/CSS bundles. The temporary fixture and screenshots may be archived or discarded separately. Automated editor-marker tests live at app/renderer/src/components/history/merge-marker-blocks.test.ts. An app merge check is Git's whitespace/conflict-marker check, not a project test suite. This QA never sends source to any hosted AI provider.
