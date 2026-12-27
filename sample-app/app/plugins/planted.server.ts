// The planted server leak: this plugin runs for every rendered page, but the variable below
// belongs to the module, so it lives as long as the server and is shared by all requests.
let keep: ReturnType<typeof createKeeper> | undefined

export default defineNuxtPlugin(() => {
  keep ??= createKeeper('server', useRuntimeConfig().public.sampleMode as Mode, () => ({
    heap: heapFiller(),
    external: Buffer.alloc(100_000),
  }))
  keep(useRoute().path)
})
