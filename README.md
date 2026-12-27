# Nuxt Audit Kit

Measures a locally running production build of a Nuxt app and reports whether its memory keeps growing. It measures and explains; it never changes the app.

**Status:** early work. It has been tested on the sample app in this repository only. `server-memory` works today, and `browser-memory` isn't in this version yet. The [spec](https://github.com/FADL285/nuxt-audit-kit/issues/1) describes the first version.

## Install

You need Node 22.13+ or 24+, on Linux, macOS or Windows through WSL. The kit isn't on npm, so clone and build it:

```sh
git clone https://github.com/FADL285/nuxt-audit-kit.git
cd nuxt-audit-kit
npm install
npm run build
npm link
```

`npm link` makes the `nuxt-audit-kit` command available everywhere. Without it, use `node <kit>/dist/cli.js` instead.

## First run

1. See if this machine is ready. `doctor` looks for missing tools, low memory, busy ports and processes left by an earlier run, and offers to install the Playwright browser:

   ```sh
   nuxt-audit-kit doctor
   ```

2. In your Nuxt 4 app, make a production build and write a starter config, `nuxt-audit-kit.json`:

   ```sh
   npx nuxt build
   nuxt-audit-kit init
   ```

3. Fill in the config: the pages to visit, the pages to skip, the names of the environment variables the app needs, and the remote hosts it may reach. Your editor completes the fields. You can also give an agent this task:

   ```text
   Follow <kit>/docs/config-guide.md to fill in nuxt-audit-kit.json for this app.
   ```

4. Look for mistakes. This starts nothing:

   ```sh
   nuxt-audit-kit validate nuxt-audit-kit.json
   ```

5. Run every check. In this version that is `server-memory`:

   ```sh
   nuxt-audit-kit all nuxt-audit-kit.json
   ```

The config holds names of environment variables, never their values. Set the values in your terminal: the app gets only the variables that the config names, plus a few basics such as `PATH`.

## Checks

`server-memory` asks whether the Node server keeps more memory the more pages it serves. It starts the built app with plain Node, so it needs no Docker and no load tool. It opens the pages in the config 4 at a time, forces garbage collection after every round, and reads the JavaScript heap and external memory. It does this once with the same pages in every round, and once with new pages in a new server process.

It is `invalid` when a page doesn't answer with HTML and status 200, or when a data request on it failed. A data request refused with a status such as 404 is only mentioned.

## Results

Each check ends with one of four results:

| Result    | Meaning                                                                     |
| --------- | --------------------------------------------------------------------------- |
| `pass`    | No leak was found within the limits below.                                  |
| `warn`    | Something is unclear or wasn't measured. The reasons say what.              |
| `fail`    | Memory grew, and kept growing in a second set of rounds that confirmed it.  |
| `invalid` | The measurement can't be trusted. It says nothing about the app: run again. |

The exit code tells a script the same:

| Code | Meaning                                |
| ---- | -------------------------------------- |
| 0    | `pass` or `warn`                       |
| 1    | `fail`                                 |
| 2    | `invalid`, or `doctor` found a problem |
| 3    | A mistake in the config or the command |

With several checks, the worst result decides, in this order: `fail`, `invalid`, `warn`, `pass`.

Every run gets a new folder, `~/nuxt-audit-kit-results/<name>/<time>`, and earlier runs are kept. Set `results` in the config to use another folder. The kit warns you if git would track it. The folder holds:

- `run.json`: the settings, versions and machine
- `summary.json`: the results, the reasons and every reading, for agents and scripts
- `report.html`: a page that explains the result and works offline

The report opens by itself when you run the command in a terminal, but never in CI. Add `--no-open` to stop that.

### What a `pass` doesn't prove

- **Only the pages in the config were visited.** A leak on another page, behind a login or after a click isn't seen.
- **A leak smaller than the noise of the readings passes.**
- **It isn't a load test.** It doesn't say how much memory a container needs or how the app behaves under traffic.
- **It is one machine.** Production may use another Node version, other data and other settings.

A `fail` has a limit too: a cache that is still filling at the end of the run looks the same as a leak.

## Work on the kit

You also need [gitleaks](https://github.com/gitleaks/gitleaks/releases) 8.30 or newer. `npm install` turns on a Git hook that scans for secrets before each push.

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

## When the secret scan stops a push

Treat a real secret as leaked if it has already reached GitHub, and replace it. Otherwise remove it from the commit that added it. A later commit that deletes it isn't enough, because the scan reads the whole history.

For a false alarm, add `gitleaks:allow` in a comment on that line, in the same commit that added the line (amend or rebase). Adding it in a later commit leaves the push blocked. If that commit can't be rewritten, for example because other branches build on it, put the `Fingerprint` that the scan prints on its own line in a `.gitleaksignore` file at the root and commit it. Explain either one in the pull request.

## License

[MIT](LICENSE)
