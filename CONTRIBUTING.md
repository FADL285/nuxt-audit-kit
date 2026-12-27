# Contributing

How to build and test the kit. To teach it a new question, see [Add a check](docs/add-a-check.md).

## Set up

Clone the repository and run `npm install`. It also turns on a Git hook that scans for secrets before each push. The hook needs [gitleaks](https://github.com/gitleaks/gitleaks/releases) 8.30 or newer on your `PATH`, and blocks every push without it.

| Task                         | Command                                   |
| ---------------------------- | ----------------------------------------- |
| Build                        | `npm run build`                           |
| Check types                  | `npm run typecheck`                       |
| Lint and check formatting    | `npm run lint`                            |
| Fix formatting               | `npm run format`                          |
| Test (builds first)          | `npm test`                                |
| Update `config.schema.json`  | `npm run schema`                          |
| Scan the history for secrets | `npm run scan:secrets`                    |
| See the command's help       | `node dist/cli.js --help` (after a build) |

Some tests run both checks on the [sample app](sample-app/README.md) and are skipped until it is built. They also need the browser that `doctor` installs. CI builds the app and never skips them.

## Where things are

| Folder         | Holds                                                                    |
| -------------- | ------------------------------------------------------------------------ |
| `src/checks`   | One folder for each check, and the interface they all share (`check.ts`) |
| `src/browser`  | Opens one page for `try`, and blocks what may write                      |
| `src/runner`   | Runs checks one after another, and saves what happened                   |
| `src/target`   | Starts and stops the built app, and guards its connections               |
| `src/pages`    | Plans the pages of each round, and reads failed data requests            |
| `src/growth`   | The rule that turns memory readings into a result                        |
| `src/report`   | The report page                                                          |
| `src/config`   | The config's schema, in one place. `config.schema.json` is made from it. |
| `src/tools`    | Tools that a check needs on the machine. `doctor` looks for them.        |
| `src/commands` | The command line                                                         |
| `sample-app`   | A Nuxt app with planted leaks, to prove the checks                       |
| `docs/adr`     | Decisions and their reasons                                              |

Use the words in the [glossary](GLOSSARY.md). When a change goes against a decision in `docs/adr`, change the decision in the same pull request and say why.

## Rules for a pull request

- **The repository is public.** Never add secrets, names of clients, internal addresses or results from real projects.
- **Show that it works.** Write the commands you ran and what they printed, and what you didn't check.
- **Never weaken a test or a limit only to make it pass.**
- **Update the docs in the same pull request** when a command, a reason or a limit changes.

## When the secret scan stops a push

Treat a real secret as leaked if it has already reached GitHub, and replace it. Otherwise remove it from the commit that added it. A later commit that deletes it isn't enough, because the scan reads the whole history.

For a false alarm, add `gitleaks:allow` in a comment on that line, in the same commit that added the line (amend or rebase). Adding it in a later commit leaves the push blocked. If that commit can't be rewritten, for example because other branches build on it, put the `Fingerprint` that the scan prints on its own line in a `.gitleaksignore` file at the root and commit it. Explain either one in the pull request.
