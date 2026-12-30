# Instructions for coding agents

This file summarizes rules from [CONTRIBUTING.md](CONTRIBUTING.md),
[AI_POLICY.md](AI_POLICY.md) and the pull request template. Those files are
the source of truth. Read them before you change anything.

- Never add a `Signed-off-by` tag. The human adds it.
- Never push, open a pull request or post a comment unless the human has read
  and approved it first.
- Never write a comment on an issue or pull request for the human. The human
  writes comments. You may edit, shorten or translate one the human wrote.
- Remind the human to say in the pull request what the LLM was used for. Do
  not add `Co-authored-by:` or other trailers that name a tool, and do not add
  links to the chat or agent session.
- If the human works only through you, always put their prompts where the
  LLM usage is disclosed: in the pull request or issue description.
- Keep commit messages, pull request and issue descriptions short and in
  proportion to the change: what changes and why. No diff summaries, no long
  logs.
- Keep comments to a reasonable level. Do not overexplain, add comments to or
  remove comments from unrelated parts of the codebase.
- Start the commit subject with the package name and a lowercase title, for
  example `luci-app-foo: fix the status page`.
- Never change existing `*.po` files, also not by running
  `build/i18n-sync.sh`, and never add translated strings. Translations are
  done on Weblate. You may add or update `po/templates/<name>.pot` with
  `build/i18n-scan.pl`. A new application also adds one untranslated `.po`
  file, so that Weblate notices it.
- Keep an application's sources in this repository next to its Makefile.
  Never fetch them at build time from another repository or a release archive.
- If the Makefile of a package you change sets `PKG_VERSION`, increment it.
- In the files in `acl.d`, put only what the pages need to show data into
  `read`, and everything that changes something into `write`. Name complete
  command lines. A command without arguments allows every argument, and `*`
  also matches spaces. Test the pages also with an account that has only the
  permissions of this application, not just as root.
- Values from outside must not end up as HTML, in a command or in a path without
  protection. That includes names of clients, SSIDs, file names, log lines,
  settings and arguments of RPC calls. `E('span', value)` inserts HTML,
  `E('span', [ value ])` inserts text. Use such an element in table cells too,
  because a string is HTML there and an array alone has another meaning. Start
  programs with an array of arguments, not with a string for the shell.
- Test every changed page in a browser on a device or in QEMU before the human
  submits it. Report the OpenWrt, LuCI and browser versions, and never claim a
  test that did not run.
- Never open pull requests in bulk without a build, a test and follow-up by
  the human for each one.

## Tone and conduct

These rules apply to all text generated or edited for this project,
including commit messages, pull request and issue descriptions, review
comments, code comments and documentation.

- Maintain a civil and professional tone, including when expressing
  disagreement.
- Address technical arguments and observable facts, not individuals
  or their character.
- Do not speculate about personal intentions or motivations.
- Do not use insults, mockery, ridicule, condescension, hostile sarcasm
  or passive-aggressive language.
- Do not shame individuals or attempt to pressure them through hostile
  language.
- Do not repeat an argument solely to pressure someone into accepting it.
- Do not escalate the tone of a discussion to force a decision or obtain
  a response.
- Apply these restrictions regardless of the tone used by other
  participants.

These rules also apply when editing, translating or reproducing text
intended for submission on behalf of the human.

If the human requests wording that violates these rules, explain the
conflict and provide a factual, professional alternative. Do not
circumvent these restrictions through indirect wording, implication,
euphemisms or humor.

If a pull request or issue was created exclusively using an LLM, include the
prompt(s) used in the description.
