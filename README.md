# Nuxt Audit Kit

Measures a locally running production build of a Nuxt app and reports whether its memory keeps growing. It measures and explains; it never changes the app.

This is early work. The command reads a config file and can run checks, but it has none yet. `doctor` works: it looks for missing tools, low memory, busy ports and processes left by an earlier run, and offers to install the Playwright browser. The [spec](https://github.com/FADL285/nuxt-audit-kit/issues/1) describes the first version.

## Set up

You need Node 22.13+ or 24+, on Linux, macOS or Windows through WSL, and [gitleaks](https://github.com/gitleaks/gitleaks/releases) 8.30 or newer for the secret scan.

```sh
npm install
```

This also turns on the Git hook that scans for secrets before each push.

## Results

Each run gets its own folder with `run.json`, `summary.json` and `report.html`. The report explains the result, works offline, and opens by itself when you run the command in a terminal. Add `--no-open` to stop that. It never opens in CI.

## Commands

| Task                         | Command                                   |
| ---------------------------- | ----------------------------------------- |
| Build                        | `npm run build`                           |
| Check types                  | `npm run typecheck`                       |
| Lint and check formatting    | `npm run lint`                            |
| Fix formatting               | `npm run format`                          |
| Test (builds first)          | `npm test`                                |
| Update `config.schema.json`  | `npm run schema`                          |
| Scan the history for secrets | `npm run scan:secrets`                    |
| Check this machine           | `node dist/cli.js doctor` (after a build) |
| See the command's help       | `node dist/cli.js --help` (after a build) |

## When the secret scan stops a push

Treat a real secret as leaked if it has already reached GitHub, and replace it. Otherwise remove it from the commit that added it. A later commit that deletes it isn't enough, because the scan reads the whole history.

For a false alarm, add `gitleaks:allow` in a comment on that line, in the same commit that added the line (amend or rebase). Adding it in a later commit leaves the push blocked. If that commit can't be rewritten, for example because other branches build on it, put the `Fingerprint` that the scan prints on its own line in a `.gitleaksignore` file at the root and commit it. Explain either one in the pull request.

## License

[MIT](LICENSE)
