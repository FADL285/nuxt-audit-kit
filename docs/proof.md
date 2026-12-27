# Proof

What both checks were measured to catch, on one quiet laptop and on the [sample app](../sample-app/README.md) only. The kit hasn't been tried on a real app yet, and results from another app will differ.

The floors, the noise ceilings and the round counts are in [`src/growth/settings.ts`](../src/growth/settings.ts). They passed this proof unchanged and are now frozen. After a change to one of them, everything here has to be measured again.

## The machine

| Detail     | Value                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Date       | 27 December 2026                                                                                                                                 |
| Kit code   | [Pull request #27](https://github.com/FADL285/nuxt-audit-kit/pull/27)                                                                            |
| Machine    | Intel Core Ultra 7 255H, 16 cores, 22 GB of memory                                                                                               |
| System     | Ubuntu 26.04, Linux 7.0                                                                                                                          |
| Node, Nuxt | 24.22.3, 4.7.1                                                                                                                                   |
| Chromium   | 159.0.8154.6, headless. The version that the kit installs, 161.0.8219.4, was [tried once on each mode](#with-the-chromium-that-the-kit-installs) |

The config had the five fixed pages of the sample app and 60 product pages. So a round of the repeat walk made 12 visits, and a round of the fresh walk opened 2 new pages. One run went at a time, with a browser and an idle dev server open beside it.

## The same result three times

Every mode ran three times for each check that it applies to. All runs of a mode gave the same, expected result. The last two columns show the lowest and highest growth of the JavaScript heap over the 12 measured rounds, in KiB. The floor is 1024.

| Mode                 | Check            | Three runs | Repeat walk      | Fresh walk     |
| -------------------- | ---------------- | ---------- | ---------------- | -------------- |
| `clean`              | `browser-memory` | `pass`     | 228 to 229       | 122 to 123     |
| `clean`              | `server-memory`  | `pass`     | 338 to 343       | 184 to 189     |
| `bounded-cache`      | `browser-memory` | `pass`     | 228 to 229       | 122            |
| `bounded-cache`      | `server-memory`  | `pass`     | 341              | 185 to 190     |
| `browser-leak`       | `browser-memory` | `fail`     | 10,788           | 2,762 to 2,763 |
| `browser-leak-fresh` | `browser-memory` | `fail`     | 228              | 1,882          |
| `server-leak`        | `server-memory`  | `fail`     | 10,920 to 10,921 | 1,949 to 1,953 |
| `server-leak-fresh`  | `server-memory`  | `fail`     | 341 to 348       | 1,950 to 1,956 |
| `broken`             | `browser-memory` | `invalid`  | not measured     | not measured   |
| `broken`             | `server-memory`  | `invalid`  | not measured     | not measured   |

DOM nodes, event listeners and external memory didn't differ at all between runs. In `clean` and `bounded-cache` they didn't grow. Heap noise was never above 24 KiB, and the ceiling is 2048.

All seven modes also ran three times through `all`. Each check gave the same result as alone, and heap growth stayed within 6 KiB of the ranges above. A leak on one side never changed the result of the other check.

### With the Chromium that the kit installs

The runs above used Chromium 159. Afterwards, every mode ran once through `all` with 161.0.8219.4, the version that the kit installs. Both checks gave the same results in all seven modes. The browser's heap growth was 3 to 6 KiB lower than with 159, and DOM nodes and listeners grew by exactly the same amount. That is far too little to repeat the other measurements for, so the leak sizes below were only measured with 159.

### Why no limit was changed

- The healthy modes grew by about a third of the heap floor at most. The planted leaks of heap and external memory grew by at least 1.7 times their floor.
- **The listener floor was the one in doubt.** One listener kept for each new page adds 18 over 12 rounds, just under the floor of 20. Its trend is above the floor, so the check doesn't pass: it gives `warn` and names the listeners. Two for each page give `fail`. A lower floor would turn that `warn` into a `fail`, but only the sample app speaks for it, and real apps may add and remove listeners less evenly.

## The smallest leak that is still caught

The sample app was built once more with a leak of a chosen size, and one metric leaked at a time. The first and last column were each measured three times, except where marked.

| Check            | What is kept                       | `fail` from | `warn`       | `pass` up to |
| ---------------- | ---------------------------------- | ----------- | ------------ | ------------ |
| `browser-memory` | Heap, for each new page            | 54 KiB      | 44 to 52 KiB | 42 KiB\*     |
| `browser-memory` | Heap, for each visit               | 9 KiB       | 7 to 8 KiB   | 6 KiB\*      |
| `browser-memory` | DOM nodes, for each new page       | 6           | 5            | 4\*          |
| `browser-memory` | Event listeners, for each new page | 2           | 1            | none         |
| `browser-memory` | DOM nodes, for each visit          | 1           | none         | none         |
| `browser-memory` | Event listeners, for each visit    | 1           | none         | none         |
| `server-memory`  | Heap, for each new page            | 52 KiB      | 40 to 50 KiB | 39 KiB       |
| `server-memory`  | Heap, for each visit               | 9 KiB       | 7 to 8 KiB   | 6 KiB        |
| `server-memory`  | External memory, for each new page | 57 KiB      | 47 to 56 KiB | 46 KiB       |

\* Measured once.

These sizes belong to this config. What counts is the total in one round: about 114 KiB has to stay behind. The numbers for each visit are small because 12 visits share that. **With fewer routes in the config, a leak in each visit has to be larger to be seen.** Heap that the healthy app adds by itself counts too, which is why heap is caught a little earlier than external memory.

## Compared with an earlier script

Browser memory was also measured with an earlier script that isn't in this repository. It opened the same pages of the sample app in the same order, in the same Chromium, once for each row. The numbers are the growth for each visit over the 12 measured rounds.

| Mode and walk               | Metric          | This kit | Earlier script |
| --------------------------- | --------------- | -------- | -------------- |
| `clean`, repeat             | Heap            | 2.0 KiB  | 2.1 KiB        |
| `clean`, fresh              | Heap            | 4.6 KiB  | 3.6 KiB        |
| `browser-leak`, repeat      | Heap            | 99.8 KiB | 99.6 KiB       |
| `browser-leak`, repeat      | DOM nodes       | 21       | 21             |
| `browser-leak`, repeat      | Event listeners | 1        | 1              |
| `browser-leak-fresh`, fresh | Heap            | 69.7 KiB | 68.3 KiB       |
| `browser-leak-fresh`, fresh | DOM nodes       | 14       | 14             |
| `browser-leak-fresh`, fresh | Event listeners | 0.67     | 0.67           |

In the fresh walk, two of three visits open a new page, so a leak in each new page shows as two thirds.

Both see the same growth. They differ in two ways:

- **The earlier script starts higher**, by 13 listeners and about 0.5 MiB of heap. It looks for links in the page through Playwright, which puts its own helper code into the page. One such call on the sample app added 13 listeners and 521 KiB. The kit doesn't do that. The difference stays constant, so it isn't growth.
- **Its heap numbers are rougher.** It rounds to 0.1 MB and collects garbage once before a reading, where the kit does it four times. So its small numbers, as in `clean`, are less exact.

## What this doesn't prove

- It is one machine and one Node version, and most of it is one Chromium version. macOS and Windows weren't measured.
- The sample app is small and steady. A real app is noisier, so a leak has to be larger there.
- A leak of heap, nodes and listeners together, as real ones often are, was only tried at the sample app's normal size.
