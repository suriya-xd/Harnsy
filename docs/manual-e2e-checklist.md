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
