# Project completion workflow

- After changes to this project, build the affected deliverables and reload the installed Chrome extension before reporting completion.
- For extension UI changes, run `bun run build:extension`, update the installed extension files if Chrome uses the managed Application Support copy, and reload the extension in each accessible participating Chrome profile.
- Reopen the extension settings page and verify the changed UI in the real extension. A local preview alone does not complete this workflow.
- If a tool policy prevents reload, report the blocker and the exact remaining user step; do not claim the extension was reloaded.
- This project-specific requirement supersedes the general preference to skip frontend builds.
