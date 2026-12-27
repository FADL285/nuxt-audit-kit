# Read the results

What each result means, what to do about it, and where the numbers are.

## Start with the report

A run prints the result of each check with its reasons, and then the path of its report. In a terminal, the report opens by itself. Add `--no-open` to stop that. It never opens in CI.

The report has one section for each check, in this order:

1. **Why**: the reasons, most important first. Read all of them. A `pass` can also have some.
2. **What to fix before running again**, or **To measure more next time**: about the measurement, not about the app.
3. **What to look at first**: possible causes. These are leads, not proven causes.
4. **Each walk** with its own result, such as the repeat walk and the fresh walk, and a chart for each metric. Under it are the numbers behind the result, and every reading.
5. **Blocked hosts**, and **Remote hosts used**, if there were any.
6. **What this check can't see.**

At the end, **For your agent** has text to paste into a coding agent. It holds the result, the numbers and the paths of the files.

[How it works](how-it-works.md) explains rounds, walks and how growth is judged.

## `pass`

No leak was found in the pages that were measured.

1. Read the reasons. "It rose at first, then stopped" means that something filled up, such as a cache. Check that it has a size limit.
2. Check that the config has the pages that matter. The kit saw [nothing else](how-it-works.md#what-the-kit-cant-catch).

## `warn`

There may be a problem, or a part wasn't measured. The reasons say which.

| Reason                                                | What to do                                                                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| "It may be growing, but the readings are borderline"  | Close other programs and run again. A real leak should show up again.                                                                             |
| "Fresh walk: not measured", or a page type "needs 58" | Add more values for that route. Set `noFreshPages` to `true` only if the app has no page type with many pages.                                    |
| "A data request was refused with status 401" or 403   | The page needs a login, and the kit doesn't log in. Use pages that work without one, or a valid token in the app's variables.                     |
| "Pages asked … for data and were kept from it"        | If the app needs that host, [allow it](config-guide.md#7-ask-before-allowing-a-remote-host). Otherwise turn off what calls it, such as analytics. |

A `warn` that you can explain, such as a page that needs a login, can stay. The part that wasn't measured is then still unknown.

## `fail`

Memory grew in the measured rounds, and kept growing in the confirmation rounds.

1. **See which walk grew.** Only the fresh walk: something is kept once for each page, such as a cache by address or id. The repeat walk, alone or together with the fresh walk: something is added on every visit.
2. **See which metric grew.**

   | Metric                    | A common cause                                                                                                                                                 |
   | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Event listeners           | A listener on `window` or `document`, or an observer, that `onBeforeUnmount` doesn't remove. Or a list that still holds removed elements with their listeners. |
   | DOM nodes                 | A listener, a timer or a widget that still points at a page that was left                                                                                      |
   | Heap only, in the browser | Plain data in a store, in `useState` or in a list that is never cleared                                                                                        |
   | Heap, on the server       | A variable outside a function, in a plugin, a composable or a server route, that collects something for each request                                           |
   | External memory           | Buffers: files or images that are kept, or answers that are never read to the end                                                                              |

3. **Rule out a cache that is still filling.** It looks the same as a leak. If a cache has a size limit, make the limit smaller in a local build and run again. If the result is then `pass`, it was the cache.
4. **Find the code.** Give the text under **For your agent** to an agent, or compare two heap snapshots yourself, [in the browser](https://developer.chrome.com/docs/devtools/memory-problems/heap-snapshots) or [on the server](https://nodejs.org/en/learn/diagnostics/memory/using-heap-snapshot).
5. **Prove the cause.** Remove what you suspect, build, and run the same check again. It should now be `pass`.

## `invalid`

The measurement can't be trusted. It doesn't mean that the app is bad, and it isn't a soft `pass`. Fix the cause and run again.

| Reason                                                                                 | What to do                                                                                                                        |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| "Set these environment variables first"                                                | Set them in the terminal that runs the kit. It doesn't read `.env` files.                                                         |
| "… is not a built Nuxt app for Node"                                                   | Build the app, and check `target.output`. The build must use Nitro's `node_server` preset, which is the default on most machines. |
| "Chromium for Playwright: it isn't installed"                                          | Run `nuxt-audit-kit doctor`.                                                                                                      |
| "The app ended by itself"                                                              | Start the built app without the kit, with the same variables, and read its error.                                                 |
| "The app's server tried to connect to …"                                               | [Allow the host](config-guide.md#7-ask-before-allowing-a-remote-host) if this check may use it, or use a local backend.           |
| "… redirected to …", or "the address is … instead"                                     | Put the final address in `routes`.                                                                                                |
| "… leads to the same page as …", or "the app stayed on the page that was already open" | Two addresses in `routes` open one page, for example because the app adds a default sort order to one of them. Remove one.        |
| "… answered with status 404 or 500", or "showed the error page"                        | Open the page yourself. Fix it, or remove the page or the parameter value from `routes`.                                          |
| "… couldn't load …", with status 5xx, 408 or 429, or no answer                         | Fix the backend, or use one that can take the requests. `server-memory` opens 4 pages at a time.                                  |
| "… loaded a new document"                                                              | The page forces a full reload, so a tab can't keep memory across it. Leave it out of `routes`.                                    |
| "The routes give only one page to visit"                                               | Add a second page. `browser-memory` has to move between pages.                                                                    |
| "The readings were too noisy to judge"                                                 | Close other programs. If the chart shows the same step again, look at what the app loads there.                                   |
| "The clock jumped"                                                                     | Keep the machine awake, and plug a laptop in.                                                                                     |

## Exit codes

For scripts and CI:

| Code | Meaning                                   |
| ---- | ----------------------------------------- |
| 0    | `pass` or `warn`                          |
| 1    | `fail`                                    |
| 2    | `invalid`, or `doctor` found a problem    |
| 3    | A mistake in the config or in the command |

With `all`, the worst result decides, in this order: `fail`, `invalid`, `warn`, `pass`. `pass` and `warn` have the same code, so read `summary.json` to tell them apart.

## Files

Every run gets a new folder, `~/nuxt-audit-kit-results/<name>/<time>`, and earlier runs are kept. Set `results` in the config to use another folder. The kit warns you if git would track it.

| File           | Holds                                                                               |
| -------------- | ----------------------------------------------------------------------------------- |
| `summary.json` | The results, the reasons and every reading. This is the one for agents and scripts. |
| `run.json`     | The config, the versions and the machine                                            |
| `report.html`  | The report. It is one file, works offline and loads nothing.                        |

The kit saves the names of environment variables and hides their values where it finds them. A plain word or number shorter than 8 characters, the word `production`, any value shorter than 4, or one that the app changed, can stay. **Look for secrets, page addresses, host names and local paths before you share the files.**

To read the results in a script:

```sh
node -p "JSON.parse(require('node:fs').readFileSync('<folder>/summary.json', 'utf8')).checks.map(({ name, result, reasons }) => [name, result, ...reasons].join('\n')).join('\n\n')"
```

In `summary.json`, memory is in bytes. A reading that is missing is `null`, never zero. `formatVersion` goes up when a change could break a script that reads the file.

It is `2` now. In version 1, `details.walks` was an object with `repeat` and `fresh`. It is now a list, because a check can have any number of walks:

- Each walk in it has a `name`, a `title`, and a `result` with its `reason` and `metrics`. A walk that was left out from the start has `skipped` instead, with `not-measured` or `none`. After a walk breaks, the ones after it are `invalid`, and their `reason` says that they weren't measured.
- The list is missing when the check ended early, such as when a walk broke before any leak was confirmed. The check's `reasons` then say why.
- Each check also has `walks`, which introduces all the walks it makes, even when it didn't finish them.
- `walk` in a reading is the name of its walk. Both memory checks still use `repeat` and `fresh`.
