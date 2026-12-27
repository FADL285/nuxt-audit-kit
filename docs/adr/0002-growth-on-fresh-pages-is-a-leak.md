# Growth on fresh pages alone is a leak

Memory kept once per distinct page is invisible when a check repeats the same pages, so each memory check makes a repeat walk and a fresh walk. Confirmed growth in the fresh walk alone is a `fail`, in the browser as well as on the server. We considered `warn` for the browser, because a tab may cache pages on purpose, and rejected it: a long visit to a large catalogue then grows without limit. When there aren't enough fresh pages, the result can't be better than `warn`, unless the config says the app has none.
