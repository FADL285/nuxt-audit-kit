# Confirm growth before calling it a leak

A memory check judges each walk by readings taken after forced garbage collection, first over one window of equal rounds. If that window grows, it runs a second window and judges it alone. For that walk, growth in both is a `fail`; growth that stops is a `pass` with a note; a borderline second window is a `warn`; readings too noisy to judge are `invalid`. The worst walk decides the check's result, in the order `fail`, `invalid`, `warn`, `pass`, so confirmed growth in either walk fails the check. A single comparison against a fixed limit was rejected because short runs flagged normal warm-up and filling caches as leaks.

## Considered options

- One run against a fixed megabyte limit: gives false alarms on short runs.
- Requiring the second window to grow at half the speed of the first or more: a filling cache makes the first window steep and can hide a slower real leak behind it.

## Consequences

A cache that isn't full by the end of the second window looks the same as a leak, and a leak smaller than the noise passes. The report says both.
