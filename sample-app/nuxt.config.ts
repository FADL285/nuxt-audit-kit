export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  telemetry: false,
  devtools: { enabled: false },
  runtimeConfig: {
    // Set when the built server starts, with NUXT_PUBLIC_SAMPLE_MODE.
    public: { sampleMode: 'clean' },
  },
  routeRules: {
    '/': { redirect: '/en' },
  },
})
