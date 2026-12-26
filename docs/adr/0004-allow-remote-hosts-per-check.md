# Allow remote hosts per project and per check

Some apps need their own staging or production backend to run, so a project can name the remote hosts it needs in its config, once. There are two lists: hosts the browser check may reach, and hosts the server check may reach. Neither includes the other, because the server check sends the same requests many times and permission to browse a backend must not become permission to load it. Everything unlisted is blocked. A blocked server connection makes that check's result `invalid`, and a blocked browser request is only listed, since analytics scripts are common there.

## Considered options

- A flag on every run: safe, but projects that always need a backend would have to repeat it each time.
- One list for all checks: allowing staging for the browser check would quietly allow repeated server requests too.
- One list with a switch for the server check: the switch would open every listed host, production included, when only staging was meant.

## Consequences

A result measured against a remote backend can differ between runs, so the report names the hosts used. It doesn't lower the result, because a leak found that way is still a leak. A page that hides a blocked browser request behind an empty state can still be measured, so the developer has to read the list of blocked hosts. Recording a backend will need its own permission when it is built.
