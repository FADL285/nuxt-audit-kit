# Server memory runs without Docker or k6

The `server-memory` check starts the app's built server as a plain Node process and sends its own fixed rounds of requests. The result depends on memory after forced garbage collection, which doesn't need production container limits or a load generator, and this way people can run the check without installing either. Docker and k6 arrive with the later load and sizing check, where they matter.

## Consequences

The local Node version can differ from production, so every run records it and warns about it. This check says nothing about how much memory a container needs.
