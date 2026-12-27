# How it works

What the kit does while a check runs, how it decides, and what it can't catch.

## Why one number isn't enough

Memory that is higher after an hour isn't always a leak. A healthy app also grows at first, while code is compiled and caches fill. And a page that never opened looks like a page that uses little memory.

So the kit doesn't compare one reading with a limit. It repeats the same amount of work many times, confirms that each page really opened, and asks whether memory **keeps** growing.

## Rounds

A check works in rounds. Every round opens the same number of pages of each type. At its end, the kit waits for the app to settle, forces garbage collection several times, and takes one reading. What is left is memory that the app really keeps.

| Part         | Rounds | Used for                                                         |
| ------------ | ------ | ---------------------------------------------------------------- |
| Warm-up      | 5      | Nothing. Growth is expected here, so the readings aren't judged. |
| Measured     | 12     | The first judgement.                                             |
| Confirmation | 12     | A second judgement, only when the first one isn't flat.          |

## Two walks

An app can keep memory on **every visit**, or only on the **first visit to each page**. One set of pages can't show both, so each check makes two walks, each from a clean start:

- The **repeat walk** opens the same pages in every round. It finds memory kept per visit.
- The **fresh walk** opens new pages of the same types in every round. It finds memory kept once per page, such as a cache by product id that never ends.

The fresh walk never opens a page twice, so it needs many different pages: 2 per round for 29 rounds, or 58 values for each page type in the config. With fewer, that page type is left out and the result is `warn` at best. If the app really has no such pages, `noFreshPages` in the config says so, and the walk is skipped.

## How growth becomes a result

Each metric is judged alone, first over the 12 measured rounds:

1. **How much did it rise?** The kit takes the median of the last three readings minus the median of the first three. It also takes the trend over all 12 readings.
2. **How noisy are the readings?** This is how far they usually lie from that trend.
3. **Is the rise real?** Both the rise and the trend have to be above a threshold. It is four times the noise, and never less than the smallest rise in this table:

   | Metric               | Checked in  | Smallest rise over 12 rounds |
   | -------------------- | ----------- | ---------------------------- |
   | JavaScript heap      | both        | 1 MiB                        |
   | External memory      | the server  | 1 MiB                        |
   | DOM node count       | the browser | 100                          |
   | Event listener count | the browser | 20                           |

If only one of the two is above the threshold, that is **borderline**. If neither is, memory is **flat**.

| Measured rounds     | Confirmation rounds | Result                                                         |
| ------------------- | ------------------- | -------------------------------------------------------------- |
| Flat                | not needed          | `pass`                                                         |
| Grew, or borderline | flat                | `pass`, with a note: it rose and then stopped, as a cache does |
| Grew                | grew                | `fail`                                                         |
| Any other mix       |                     | `warn`                                                         |

Readings that are too noisy to judge give `invalid`, unless memory clearly grew in both parts. The worst metric decides the walk, and the worst walk decides the check. From worst to best: `fail`, `invalid`, `warn`, `pass`.

These numbers are in [`src/growth/settings.ts`](../src/growth/settings.ts). They were tried on the sample app and didn't need a change: a clean app stayed well below 1 MiB, and its planted leaks were well above. [Proof](proof.md) has the measurements.

## `browser-memory`

The kit starts the built app and opens it in headless Chromium. It then moves between the pages with the app's own router, inside one tab, as a visitor who clicks links does. Each round ends on the same page. The metrics are the JavaScript heap, DOM nodes and event listeners.

After every move, the kit confirms that the address changed, that the document wasn't replaced, that no error page appeared and that the page's data loaded.

It needs at least two different pages. It can also measure an app that you started yourself: set `target.url` to its local address instead of `target.output`. The kit then can't see or stop the connections of that app's server.

## `server-memory`

The kit starts the built app with plain Node, so you need no Docker and no load tool. It requests the pages, 4 at a time, reads each answer to the end, and waits until no request is open before a reading. The metrics are the JavaScript heap and external memory. RSS is in the report for information only.

It always starts the app itself, so it needs `target.output`.

## What the app may reach

While it is measured, the app can reach only your machine. A remote host has to be in `allowedHosts` in the config, which has one list for each check. [The config guide](config-guide.md#7-ask-before-allowing-a-remote-host) says what happens when a host is blocked and when data fails to load.

This is a safety net with holes. **The kit can't watch or block these connections**, so don't rely on it alone to protect a production backend:

- connections of an app that you started yourself (`target.url`)
- connections of a helper program that isn't Node, or a Node process that the app starts with its own environment variables
- connections of native add-ons that don't use Node's networking
- anything behind a proxy or tunnel on your machine, because the app only connects to your machine

## What `try` blocks

`try` opens a page without measuring it. While it does, the browser can't send a request that may change data:

- **Allowed:** GET, HEAD and OPTIONS, and a GraphQL request sent by POST when its body is clearly one plain query.
- **Blocked and named:** every other method, a GraphQL mutation or subscription, a batch, a persisted query, a body that the kit can't read, and every WebSocket.

It covers `fetch`, XHR, forms, `sendBeacon`, link pings, popups, frames and workers, also while a page is being left. Service workers are turned off. So are shared workers, `fetchLater`, `WebSocketStream` and WebTransport, because their requests can't be seen. An app that needs one of them may behave differently. The browser's HTTP cache is off too.

A tool that a page offers through WebMCP runs in the page like its other scripts, so the same rules hold for it. What the tool says about itself, such as that it only reads, changes nothing. A blocked tool can still answer that it worked, so read the list of blocked requests too. When a tool leads to the app's error page, to another site or to a page in `skip`, `try` says so and doesn't list that page.

The kit can't see these:

- **A write by the app's own server.** If opening a page changes something on the server, `try` does that too. Put such a page in `skip`.
- **A GET that changes data.** It looks like any other read.
- **A WebSocket that a worker opens**, in an app that you started yourself on `https`, or in an embedded page from an `https` address. In an app that the kit starts, it is blocked.
- **A redirect over HTTPS.** When an allowed GraphQL query is redirected, the new address can't be stopped. If that address has a query of its own, such as `?query=mutation…`, the server there may run it. `try` then names the write as one that was sent, and ends with exit code 2.

## How a scenario is replayed

`try` does the steps of a scenario once, in the order of the config, without AI. After each step it waits until the page has made no request for half a second, for up to 5 seconds. Only between two `expect` steps it doesn't, so that a message that shows for a moment is seen.

- **Each wait gets 10 seconds.** An element first has to be visible and be the only match, then be enabled, and then be where the mouse can reach it. Each of these has its own 10 seconds, and so has the action itself. When something still seems to be in front of the element, the browser tries the click or hover anyway, and decides.
- **An `expect` is looked at twice.** The kit first waits until the step before it can be done, and then the `expect` must not hold yet. Only then does it show that the step did something. Only text that a visitor can see counts.
- **It stops at the first problem.** That is also a step that leads to an error page or status, to another site or to a page in `skip`. A plain link to a skipped page is stopped before it opens. A move inside the app or a redirect is only noticed afterwards.
- **A late answer can lead away unnoticed.** When the answer to a step takes longer than those 5 seconds and then leads to a page in `skip`, a scenario that is already done has passed.

A blocked write doesn't stop a scenario by itself. It is named at the end, and an `expect` that needs its answer fails.

## What the kit can't catch

A `pass` means that no leak was found in what was measured. These stay hidden.

**Outside the walks**

- **Pages that aren't in the config.** The kit doesn't discover pages.
- **Anything behind a click, a form, scrolling or a login.** The kit only opens pages, as a signed-out visitor.
- **Other browsers.** Only Chromium is used, in one window size.
- **Other processes and worker threads.** On the server, only the main thread is measured. An app that serves pages from several processes, as with Nitro's `node_cluster` preset, gives `invalid`.
- **Other conditions.** Production can have another Node version, other data and other settings.

**Too small or too slow**

- **A small leak.** What counts is how much memory a whole round keeps. Heap has to rise by about 114 KiB in each round for a `fail`, and by more when the readings are noisy. These are the limits that were [measured](proof.md) on the sample app. Between the two columns, the result was `warn`:

  | Kept                                      | Seen as `fail` from  | Not seen (`pass`) up to |
  | ----------------------------------------- | -------------------- | ----------------------- |
  | Browser heap, for each new page           | 54 KiB               | 42 KiB                  |
  | DOM nodes, for each new page              | 6                    | 4                       |
  | Event listeners, for each new page        | 2 (one gives `warn`) | none                    |
  | Browser heap, for each visit              | 9 KiB                | 6 KiB                   |
  | Server heap, for each new page            | 52 KiB               | 39 KiB                  |
  | Server external memory, for each new page | 57 KiB               | 46 KiB                  |
  | Server heap, for each visit               | 9 KiB                | 6 KiB                   |

  The sizes for each visit are for a round of 12 visits. A config with fewer routes has fewer visits in a round, so a leak must be larger to be seen.
- **A cache that fills slowly.** The opposite mistake: a cache with a size limit that isn't full at the end of the run looks like a leak and gives `fail`.

**Failed data that looks healthy**

A page without its data keeps less memory, so the kit looks for data requests that failed. It can miss them in these cases:

- **The app catches the error** in its own server code and answers with status 200.
- **The app sets `experimental.renderJsonPayloads` to `false`** in `nuxt.config`. The kit reads failures on the server from the JSON that Nuxt writes into each page, and this setting removes it.
  - `server-memory` can't see any failed data then. The reasons name the pages, but the result can still be `pass`.
  - `browser-memory` still sees the failures that reach the browser. Its gap is the first page of a walk: when that page also asks a blocked host for data, an error that happened only on the server gives `warn` instead of `invalid`.

  If your app uses this setting, make sure that its backend works during the run.

**Other questions**

- **It isn't a load test.** It doesn't say how much memory a container needs or how the app behaves under traffic.
- **It doesn't find the line of code.** The report gives leads, never proven causes.
