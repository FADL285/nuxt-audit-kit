# Sample app

A small Nuxt 4 app that behaves well or badly on request. It proves that the kit's checks catch a known problem and leave a healthy app alone. It uses no outside service.

## Run it

You need Node 22.22.3+, 24.15+ or 26+, because Nuxt does. This is newer than what the kit itself needs.

```sh
npm ci
npm run build
NUXT_PUBLIC_SAMPLE_MODE=browser-leak npm start
```

One build serves every mode. The mode is read when the server starts, and an unknown one stops it.

| Mode                 | Behaviour                                                                                    |
| -------------------- | -------------------------------------------------------------------------------------------- |
| `clean` (default)    | Keeps nothing.                                                                               |
| `browser-leak`       | The tab keeps about 100 KB of heap, 21 DOM nodes and 1 event listener on every page visit.   |
| `browser-leak-fresh` | The same, but only on the first visit to each address.                                       |
| `server-leak`        | The server keeps about 100 KB of heap and 100 KB of external memory for every rendered page. |
| `server-leak-fresh`  | The same, but only for the first render of each address.                                     |
| `bounded-cache`      | Both sides keep the same amounts for the last 10 addresses, so they grow and then stop.      |
| `broken`             | Three pages break, as listed below. The rest work.                                           |

The bounded cache fills during a warm-up of 5 rounds when each round has at least 2 fresh pages.

## Audit it

[`nuxt-audit-kit.json`](nuxt-audit-kit.json) is a ready config with two fixed pages, 60 products, and scenarios that use every kind of step. [Install the kit](../README.md#install), build the app, and run this here. The kit starts the app itself:

```sh
NUXT_PUBLIC_SAMPLE_MODE=browser-leak nuxt-audit-kit all nuxt-audit-kit.json
```

| Mode                 | `browser-memory`   | `server-memory`    |
| -------------------- | ------------------ | ------------------ |
| `clean`              | `pass`             | `pass`             |
| `browser-leak`       | `fail`             | `pass`             |
| `browser-leak-fresh` | `fail`, fresh walk | `pass`             |
| `server-leak`        | `pass`             | `fail`             |
| `server-leak-fresh`  | `pass`             | `fail`, fresh walk |
| `bounded-cache`      | `pass`             | `pass`             |
| `broken`             | `invalid`          | `invalid`          |

"Fresh walk" means that only the walk over new pages finds it. [How it works](../docs/how-it-works.md#two-walks) explains the two walks.

## Pages

| Address                                    | In `broken` mode                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `/`                                        | Redirects to `/en`, as in the other modes.                                                    |
| `/en`                                      | Works.                                                                                        |
| `/en/about`                                | A server error: status 500, and inside a tab the page opens but its data request returns 500. |
| `/en/faq`                                  | An error page: status 404, and inside a tab it appears without any failed request.            |
| `/en/contact`                              | A page change that never finishes. Opening the address directly works.                        |
| `/en/shipping`                             | Works.                                                                                        |
| `/en/products/0001` to `/en/products/2000` | Work. Every product page has about the same size.                                             |
| `/en/actions`                              | Works. It has a menu, a hint, a note and a form that sends a message.                         |
| `/en/endless`                              | Works. Its list loads more for as long as you scroll.                                         |

The last two are for [`try`](../README.md#see-what-a-visitor-can-do-on-a-page). No other page links to them, so that they don't change what the checks measure.

## Test it

```sh
npx playwright install chromium
npm test
```

The tests need a build. They start the app in each mode, visit pages, and read memory after garbage collection to confirm that the planted behaviour is there and nothing else is.
