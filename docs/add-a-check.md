# Add a check

A check is one question about a built Nuxt app, with its own command. This page adds a small one, `page-size`, that fails when a page sends too much HTML.

A check only measures. The runner does the rest: it reads the config, looks for tools, plans the pages, starts and stops the app, blocks remote hosts, saves the results, writes the report and sets the exit code.

## 1. Write the check

Give it a folder, with an `index.ts` that exports a `Check`. This one is `src/checks/page-size/index.ts`:

```ts
import type { Check } from '../check.js'

const LIMIT_KB = 200
const toKb = (bytes: number) => Math.ceil(bytes / 1024)

/** Asks whether a page sends more HTML than it should. */
export const pageSize: Check = {
  name: 'page-size',
  summary: 'Does a page send too much HTML?',
  tools: [],
  needsBuiltOutput: false,
  limits: ['Only the HTML was measured, without scripts, styles and images.'],
  allowedHosts: 'browser',
  workload: { rounds: 1, pagesPerType: 1, concurrency: 1 },

  async measure({ plan, startTarget, signal }) {
    const { url } = await startTarget()
    const sizes: Record<string, number> = {}
    for (const page of plan.repeat.flat()) {
      const response = await fetch(url + page, { signal, redirect: 'manual' })
      if (response.status !== 200) {
        throw new Error(`${page} answered with status ${response.status}.`)
      }
      sizes[page] = (await response.arrayBuffer()).byteLength
    }

    const tooBig = Object.entries(sizes).filter(([, size]) => size > LIMIT_KB * 1024)
    return {
      result: tooBig.length > 0 ? 'fail' : 'pass',
      reasons:
        tooBig.length > 0
          ? tooBig.map(([page, size]) => `${page} sends ${toKb(size)} KB of HTML.`)
          : [`Every page sends at most ${LIMIT_KB} KB of HTML.`],
      details: { sizes },
    }
  },
}
```

[`src/checks/check.ts`](../src/checks/check.ts) describes every field. The ones that need a decision:

| Field              | Decide                                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `needsBuiltOutput` | `true` when the kit has to start the app itself, for example to read the memory of its process                                                                           |
| `allowedHosts`     | `server` when the check sends the same requests many times. That permission is [separate on purpose](adr/0004-allow-remote-hosts-per-check.md).                          |
| `workload`         | How many rounds, pages of each type and open requests. The runner plans the pages from it. When remote hosts are allowed, it also prints these numbers before it starts. |
| `limits`           | What a `pass` can't promise. The report shows these sentences.                                                                                                           |

In `measure`:

- **Throw when the measurement breaks.** The result is then `invalid`, with your message as the reason. Never return `pass` for a page that didn't open.
- **Return `warn` when a part wasn't measured**, or when the evidence isn't clear.
- **Listen to `signal`.** It aborts on Ctrl+C, or when the app crashes. The runner waits 5 seconds and then moves on without the check.
- **Write reasons as plain sentences** that name the page and say what to do.

## 2. Add it to the list

In [`src/checks/index.ts`](../src/checks/index.ts). `all` runs the checks in this order:

```ts
import { pageSize } from './page-size/index.js'

export const checks: readonly Check[] = [browserMemory, serverMemory, pageSize]
```

The command, its help and its place in `all` come from this line. Try it:

```sh
npm run build
NUXT_PUBLIC_SAMPLE_MODE=clean node dist/cli.js page-size sample-app/nuxt-audit-kit.json
```

```text
page-size: pass
  Every page sends at most 200 KB of HTML.
Results: ~/nuxt-audit-kit-results/sample-app/2026-12-27T00-25-38Z
Report: ~/nuxt-audit-kit-results/sample-app/2026-12-27T00-25-38Z/report.html
```

## 3. Add what it needs

**A tool on the machine.** Describe it in `src/tools`, as [`chromium.ts`](../src/tools/chromium.ts) does. Add it to `tools` in the check, so that a missing one gives `invalid` before anything starts, and to `src/tools/index.ts`, so that `doctor` looks for it.

**Memory readings.** Use `measureMemory` in [`src/checks/memory-walks.ts`](../src/checks/memory-walks.ts), as both memory checks do, so that the same growth always gets the same result. It makes the walks one after another, saves every reading, runs the confirmation rounds when they are needed, and returns the outcome. The worst walk decides the result. A leak that one walk confirmed stays a `fail` when a later walk breaks. The report then draws the charts of each walk. Your check only brings:

1. `MEMORY_ROUNDS` for `workload.rounds`, and `GROWTH_LIMITS` in `limits`.
2. `walks` in the check, which gives the name, the title and one sentence about each walk, for the report. A check can have any number of walks.
3. `walks` in the call, with the same names and titles and the pages of each round. For the repeat walk and the fresh walk, use `pageWalkLabels` and `planPageWalks`.
4. `open`, which makes a clean start for one walk. What it returns opens the pages of a round, takes one reading after garbage collection, and closes. Return `null` for a value you couldn't read, never zero.
5. `missedContent`, which says if pages were measured without all their content. A `pass` is then a `warn`.

`server-memory` is the shorter example of the two. A new metric also needs a floor and a noise ceiling in `METRICS`.

**Pages that lost their data.** Judge failed requests [as the other checks do](adr/0005-failed-data-requests-by-cause.md), with `src/pages/data-requests.ts`.

## 4. Prove it

A check that nobody has seen fail proves nothing. Plant the problem in the sample app, behind a mode, so that one build can be good or bad:

1. Add the mode's name to `MODES` in [`modes.ts`](../sample-app/shared/utils/modes.ts). The name alone changes nothing.
2. Read the mode where the problem belongs, and do the wrong thing only there. For `page-size`, [the products API](../sample-app/server/api/products/[id].ts) could return a very long text. For memory, the [server](../sample-app/app/plugins/planted.server.ts) and [browser](../sample-app/app/plugins/planted.client.ts) plugins already keep things by mode.
3. Describe the mode in [the sample app's README](../sample-app/README.md), and test that the problem is really there in `sample-app/test`.

A check is done when all of these were run:

- [ ] It gives `fail` for the planted problem.
- [ ] It gives `pass` for the `clean` mode.
- [ ] It gives `invalid` for a broken run, such as a page that doesn't open.
- [ ] It gives the same result three times.
- [ ] It gives the same result alone and through `all`.
- [ ] Automated tests cover it, with the real command on the sample app. [`test/server-memory.test.ts`](../test/server-memory.test.ts) is an example.
- [ ] Someone who didn't write it has reviewed it.

## 5. Write it down

- Add the check to the README and to [How it works](how-it-works.md), with what it can't catch.
- Add its reasons, and what to do about them, to [Read the results](results.md).
- If it measured something you had to choose a limit for, add the numbers to [Proof](proof.md).
- If it needs something new in the config, update [the guide](config-guide.md).
