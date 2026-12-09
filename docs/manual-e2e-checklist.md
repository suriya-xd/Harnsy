# Manual E2E checklist

Needs VS Code UI and an Anthropic API key. Use a fresh empty folder.

- [ ] Run "Ideation: SDK Check" first; it must succeed.
- [ ] Run "Ideation: New Project" and interview for a toy app.
- [ ] Offer an idea that contradicts an accepted one: Claude must flag it and name the id.
- [ ] Offer a solid idea: Claude acknowledges it and the inline Confirm appears.
- [ ] Reject one Claude proposal, then try to make Claude re-propose it: it must refuse.
- [ ] Park one item.
- [ ] Reload the VS Code window mid-interview: the panel rehydrates and the conversation continues.
- [ ] Sign off.
- [ ] Approve BUILD.md; the terminal launches `claude`.
- [ ] Check that `docs/plan/*.md` match the panel exactly and the rejected feature appears only under "Out of scope".
- [ ] Reopen the plan, change one item, re-sign-off, and check that "Plan changes" is appended.
- [ ] In the Features stage, add a feature of your own with "+ add" (title, acceptance criterion and MVP/Later are required), and tell Claude about another one in chat; set MVP/Later on its card; check the features stage can be completed.
- [ ] Accept a feature, then reject it: a "Reject F#? Yes / No" step appears. Restore a rejected item and accept a parked one; on your next chat message Claude acknowledges the changes.
- [ ] Run "Ideation: Set API Key" and enter a bad key, then send a message: chat says the key was rejected and cleared. Send again (you are prompted for a key) or run "Ideation: Set API Key" with the real key; the next message works.
- [ ] At BUILD.md review choose Edit, then close the "Edit BUILD.md" toast with its X: the status-bar "Approve BUILD.md" item stays. Later run "Ideation: Approve BUILD.md" from the Command Palette: the terminal launches `claude`.
- [ ] Re-sign-off with the first build still running: no second terminal starts; an info message asks you to tell the running session to apply the Plan changes, and "Open new terminal" runs `claude "Read the latest Plan changes in CLAUDE.md and BUILD.md and apply them"`.
- [ ] After a VS Code restart, run "Ideation: Open Plan" (the panel is not restored automatically).
- [ ] Press Stop while Claude is answering, then send another message: no error entry appears for the stopped turn, and the next reply arrives and re-enables the composer.
