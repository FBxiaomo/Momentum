# Settings and feedback patterns

This worktree adapts the **interaction principles**, not the runtime or source, of [Mochi Compose](https://github.com/feice11/mochi-compose/tree/fa3f0933420356017cb8c34253556aa1ac7f0638). No Compose dependency, third-party shader, glass recipe or icon is bundled. Momentum keeps its own theme, controls, keyboard semantics and motion tokens.

- A SettingsGroup labels related settings once; controls retain their actual persistence logic. Separate unrelated tasks, inset their dividers, and adapt the layout to available content width.
- Short notices are transient, deduplicated and bounded. Only a caller with a known failed operation calls toastError; errors take priority. Actionable import/save errors also stay next to the originating form for correction and retry. A toast is not a transaction or a success signal.
- Run the isolated desktop-renderer check with an existing Edge installation: `node scripts/settings-qa/run.mjs [output-directory]`. It exercises the real settings dialog and routing inside the dialog, with an in-memory settings bridge and a simulated import failure. It does not update an account or install tools. Output includes PNGs and an assertion record. This is not a packaged app or operating-system notification test.
