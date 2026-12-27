# Nuxt Audit Kit

Tells you, before a release, whether your Nuxt app keeps using more memory the longer it runs.

It runs the production build of your app on your own machine, opens its pages again and again, and reads the memory after garbage collection. You get one of four results, the numbers behind it, and a report page that explains them. The kit measures and explains. It never changes the app.

It has two checks:

| Check            | Question                                                      |
| ---------------- | ------------------------------------------------------------- |
| `browser-memory` | Does a tab keep more memory as a visitor moves between pages? |
| `server-memory`  | Does the Node server keep more memory as it serves pages?     |

**Status:** early work, tested on the [sample app](sample-app/README.md) in this repository only.

| Version | Support                                                                                                                        |
| ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Nuxt 4  | Supported                                                                                                                      |
| Nuxt 5  | Not supported yet. A [weekly job](https://github.com/FADL285/nuxt-audit-kit/actions/workflows/nuxt-5.yml) tries the kit on it. |
| Nuxt 3  | It may work. Nobody tests it, and nothing is promised.                                                                         |

## Install

You need Linux, macOS, or Windows through WSL, with Node 22.13+ or 24+. The kit isn't on npm, so clone and build it:

```sh
git clone https://github.com/FADL285/nuxt-audit-kit.git
cd nuxt-audit-kit
npm install
npm run build
npm link
```

`npm link` makes the `nuxt-audit-kit` command available everywhere. Without it, write `node <kit>/dist/cli.js` instead, where `<kit>` is the folder you cloned.

To update the kit later, run `git pull`, `npm install` and `npm run build` in its folder.

Then see if the machine is ready:

```sh
nuxt-audit-kit doctor
```

`doctor` looks for missing tools, low memory, busy ports and processes left by an earlier run. In a terminal it offers to install Chromium for Playwright, which `browser-memory` needs. It ends with `Ready to measure.` or with what to fix.

## See it catch a leak

Try the kit on the sample app first, to see a result that you know is right. The app needs a newer Node than the kit: 22.22.3+, 24.15+ or 26+. In the kit's folder:

```sh
cd sample-app
npm ci
npm run build
NUXT_PUBLIC_SAMPLE_MODE=server-leak nuxt-audit-kit server-memory nuxt-audit-kit.json
```

In `server-leak` mode the app keeps some memory for every page it renders. In less than a minute, the check ends with `fail` and opens its report:

```text
server-memory: fail
  Repeat walk: JavaScript heap: it grew, and kept growing in the confirmation rounds. External memory: it grew, and kept growing in the confirmation rounds. Fresh walk: JavaScript heap: it grew, and kept growing in the confirmation rounds. External memory: it grew, and kept growing in the confirmation rounds.
  Measured with Node 22.24.0. If production uses another version, its memory may behave differently.
Results: ~/nuxt-audit-kit-results/sample-app/2026-12-27T00-20-25Z
Report: ~/nuxt-audit-kit-results/sample-app/2026-12-27T00-20-25Z/report.html
```

Now run the same command with `NUXT_PUBLIC_SAMPLE_MODE=clean`. The app keeps nothing, and the result is `pass`. The sample app has [more modes](sample-app/README.md), such as a leak in the browser.

## Audit your app

1. In your app's folder, make a production build and a starter config, `nuxt-audit-kit.json`:

   ```sh
   npx nuxt build
   nuxt-audit-kit init
   ```

2. Fill in the config. It names the pages to open, the pages to skip, the environment variables the app needs and the remote hosts it may reach. An agent can do this for you:

   ```text
   Follow <kit>/docs/config-guide.md to fill in nuxt-audit-kit.json for this app.
   ```

   To do it by hand, follow the same [guide](docs/config-guide.md). Your editor completes and checks the fields.

3. Look for mistakes in the config. This starts nothing:

   ```sh
   nuxt-audit-kit validate nuxt-audit-kit.json
   ```

4. Set the variables that the config names in this terminal. The kit doesn't read `.env` files. **The app gets only the variables you named**, plus a few basics such as `PATH`. Any other one is ignored, so the app may then run in another way than you expect. The kit warns you only about those that start with `NUXT_`.

5. Close other heavy programs, keep the machine awake, and run both checks:

   ```sh
   nuxt-audit-kit all nuxt-audit-kit.json
   ```

   They run one after the other and take a few minutes with a small app. No progress is shown until the end. To run one of them, write its name instead of `all`.

## See what a visitor can do on a page

```sh
nuxt-audit-kit try nuxt-audit-kit.json /en/contact
```

`try` measures nothing. It opens one page, scrolls to its end or for at most 20 screens, and lists the page's forms, buttons, fields and links with a way to find each one. It is meant for an agent as much as for you, so text from the page is in quotes and marked as data.

Requests from the browser that may change data are blocked and named, so `try` doesn't send a form or place an order. [How it works](docs/how-it-works.md#what-try-blocks) says what counts as one, and what the kit can't see. The exit code is 0 when the page was shown and 2 when it wasn't, or when a write got out.

`try` also replays a scenario: steps that you write in the config, such as opening a menu and closing it again.

```sh
nuxt-audit-kit try nuxt-audit-kit.json open-menu
```

It prints each step, the requests that it caused, and the page after the last step or after the one that failed. The exit code is 0 when every step worked, and 2 when one failed or a write got out. [The config guide](docs/config-guide.md#8-write-scenarios-if-the-developer-wants-them) says how to write one. The checks don't measure scenarios yet.

### Call a tool that the page offers

Some pages offer tools to agents through [WebMCP](https://webmachinelearning.github.io/webmcp/). `try` lists them with their input when there are any. To call one:

```sh
nuxt-audit-kit try nuxt-audit-kit.json /en/contact --tool send_message --input '{ "message": "Hello" }'
```

It prints the tool's answer and then the page as the tool left it. What a tool writes is blocked too, whatever the tool says about itself. The exit code is 2 when the page has no such tool, or when the tool led out of the app, to its error page or to a page in `skip`. WebMCP is a draft, so a page that works in one version of Chromium may offer nothing in another.

## Read the result

| Result    | Meaning                                                          | What to do                                                                     |
| --------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `pass`    | No leak was found in what was measured.                          | Read what the check [can't see](docs/how-it-works.md#what-the-kit-cant-catch). |
| `warn`    | Something is unclear, or a part wasn't measured.                 | Read the reasons, close the gap and run again.                                 |
| `fail`    | Memory grew, and kept growing in a second set of rounds.         | Look for the leak. The report says where to start.                             |
| `invalid` | The measurement can't be trusted. It says nothing about the app. | Fix the cause that the reasons name and run again.                             |

**A small leak passes.** On the sample app, `browser-memory` gives `fail` from about 54 KiB of heap kept for each new page, and `server-memory` from about 52 KiB. [The proof](docs/proof.md) has every size.

[Read the results](docs/results.md) goes through each one, with the most common reasons and their fixes. It also covers exit codes and the files a run writes.

## Documentation

| Page                                     | For                                                             |
| ---------------------------------------- | --------------------------------------------------------------- |
| [Fill in a config](docs/config-guide.md) | Setting up an app, by hand or with an agent                     |
| [Read the results](docs/results.md)      | Knowing what a result means and what to do next                 |
| [How it works](docs/how-it-works.md)     | How memory is measured and judged, and what the kit can't catch |
| [Proof](docs/proof.md)                   | What the checks were measured to catch on the sample app        |
| [Contributing](CONTRIBUTING.md)          | Building and testing the kit                                    |
| [Add a check](docs/add-a-check.md)       | Teaching the kit a new question                                 |
| [Glossary](GLOSSARY.md)                  | The words these pages use                                       |
| [Decisions](docs/adr)                    | Why the kit works this way                                      |

## License

[MIT](LICENSE)
