# Allow remote hosts per project and per check

Some apps need their own staging or production backend to run, so a project can name the remote hosts it needs in its config, once. There are two lists: hosts the browser check may reach, and hosts the server check may reach. Neither includes the other, because the server check sends the same requests many times and permission to browse a backend must not become permission to load it. Everything unlisted is blocked. A blocked server connection makes that check's result `invalid`, because its pages may be incomplete. The exception is a leak that the repeat walk had already confirmed when the fresh walk was blocked: it stays a `fail`, as [ADR 0001](0001-confirm-growth-before-calling-it-a-leak.md) says, because the pages that showed it were complete. In the browser, a blocked data request (fetch or XHR) means the check can't do better than `warn`, and the host is named. Blocked images and external scripts are only listed, since they are common and rarely change what the app keeps in memory.

## Considered options

- A flag on every run: safe, but projects that always need a backend would have to repeat it each time.
- One list for all checks: allowing staging for the browser check would quietly allow repeated server requests too.
- One list with a switch for the server check: the switch would open every listed host, production included, when only staging was meant.

## Consequences

A result measured against a remote backend can differ between runs, so the report names the hosts used. It doesn't lower the result, because a leak found that way is still a leak. A page can hide a blocked data request behind an empty state, which is why it can't end in a `pass`. Some analytics tools send data the same way, so they cause a `warn` until their host is allowed. Recording a backend will need its own permission when it is built.
