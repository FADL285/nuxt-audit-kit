# Judge a failed data request by its cause

A page can answer with status 200 while the data inside it failed, and an empty page keeps less memory than a real one. Both memory checks therefore look at the page's data requests as well as the page itself, and treat a failure by what it most likely means:

- A 5xx status, 408, 429, no answer, or an error thrown in `useFetch` or `useAsyncData` makes the check's result `invalid`. The backend broke or was overloaded, so the measured page wasn't the real one.
- 401 or 403 means the check can't do better than `warn`, and the page and status are named. The page probably needs a login, so the check measured only what a signed-out visitor sees.
- 404 and any other 4xx status is only noted in the reasons, because some apps ask for optional data that may not exist.

This is about data requests. A page that itself answers with the wrong status or shows an error page still makes the result `invalid`.

## Considered options

- Making every failed request `invalid`: one optional 404 would make an app impossible to audit.
- Only noting every failed request: an empty page could end in a `pass`.

## Consequences

An app that catches a failure in its own server code and answers 200 looks healthy from outside, and the checks can't see it. A 404 for data the page does need is easy to miss, so the developer has to read the reasons. Requests the kit itself blocked follow ADR 0004. A blocked request also shows up as failed data on its page, so it can excuse such a failure there, but only one that came up in the browser and has no status of its own. The result is then `warn`, and a reason names the page, because something else may have failed too.
