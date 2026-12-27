# Confirm growth before calling it a leak

A memory check judges each walk by readings taken after forced garbage collection, first over one window of equal rounds. If that window grows, it runs a second window and judges it alone. For that walk, growth in both is a `fail`; growth that stops is a `pass` with a note; a borderline second window is a `warn`. Readings too noisy to judge are `invalid`, with one exception: growth has to be larger than the noise, so clear growth in both windows is a `fail` however noisy the readings are. A noisy first window that grew still gets its second window. Each metric is judged on its own and the worst one decides the walk, so a metric that is too noisy doesn't hide a leak in another. A lost reading in any metric still makes the whole walk `invalid`, because the measurement itself broke. The worst walk decides the check's result, in the order `fail`, `invalid`, `warn`, `pass`, so confirmed growth in any walk fails the check. That also holds when a page breaks in a later walk, or when the app's server ends or tries to reach a blocked host there: that walk is `invalid`, and the reasons name the cause. The walks after it are not made, and count as `invalid` too. A run that the developer stops, or a machine that sleeps, still makes the whole check `invalid`. A single comparison against a fixed limit was rejected because short runs flagged normal warm-up and filling caches as leaks.

## Considered options

- One run against a fixed megabyte limit: gives false alarms on short runs.
- Requiring the second window to grow at half the speed of the first or more: a filling cache makes the first window steep and can hide a slower real leak behind it.
- Making every noisy walk `invalid`: hides a leak that is plain in both windows.

## Consequences

A cache that isn't full by the end of the second window looks the same as a leak, and a leak smaller than the noise passes. The report says both.
