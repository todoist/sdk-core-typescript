<!--
Write this for a teammate who has never worked on this part of sdk-core.
Explain it the way you would if they sat next to you: plain words, short
sentences, and any project term explained the first time you use it.

The diff already shows how the code changed, so don't repeat it. In TL;DR, Why
and What changes, don't name internal files, functions, types or modules.
Explain why the PR exists and what changes in behaviour: what the exports and
their options do for the SDKs built on this package, and what those SDKs then
send over the wire or throw to the apps that use them. Exports and options are
what the SDKs write, so name them when they help. A refactor may name the symbol
it moves or renames when that is the point of the PR.

This repository is public. Don't link internal threads, documents or private
repositories, and don't paste real user data or tokens.

If the description doesn't fit on one screen, cut it or link to the issue. Omit
sections that don't apply, with their headings and placeholders. Remove all
instructional HTML comments from the final PR description.

The PR title becomes the squash commit and sets the release: `feat:` is a minor,
`fix:` and `perf:` a patch, and `!` (as in `feat!:`) a major. Other types don't
release.
-->

## ⚡ TL;DR

<!-- One or two sentences a reviewer can read in a few seconds. Don't repeat them in Why. -->

## 🤔 Why

<!--
What problem does this solve, or which feature is it part of? What happens today
without it? Ground it in the issue, the request or a measurement; don't invent a
problem. If a number helps, show it, and say how you measured it.
-->

## 🛠 What changes

<!--
Describe what changes in behaviour, not in the code. A before/after example of a
request on the wire, or of what an SDK passes in and gets back, often says more
than paragraphs. For a change to a flow, use a before/after Mermaid diagram.

Name the SDKs the change reaches, and what their users see differently when a
request or an error changes.

If the SDKs must change anything, such as an export, an option, a dependency or
the Node version, say what they change and mark the title with `!`.

Add only if relevant, one sentence each: a trade-off, a known gap, and why the
SDKs' bundle size went up, if it did.

If the PR is part of a stack, describe only what it adds on top of the PR below it.
-->

## 🔗 Reference

<!-- GitHub issues (Closes #...) and related PRs, including the SDK PRs that pick up the change. -->

## 🧪 Test plan

<!--
Steps a reviewer can run, with checkboxes for what to check. Pack this branch
with `npm run build && npm pack`, install the tarball in one of the SDKs
(`npm install --no-save <tarball>`), then run that SDK's tests or call a
changed method through it. Say which SDK. Don't list this repo's
`npm run verify` or other checks its CI runs.

End with a "Not verified:" line for anything you couldn't check, such as the
other SDKs, a browser bundle, a real API call or the other Node versions CI tests
on. If manual testing doesn't apply, replace the steps with a brief reason, e.g.
"Not applicable: this PR only changes tests; green CI is enough."

Example:
1. Pack this branch and install the tarball in todoist-sdk-typescript.
    - [ ] Its `npm test` passes.
    - [ ] Its browser bundle test still leaves undici out.
-->
