import { useRuntimeConfig } from 'nuxt/server'

// A misspelled mode would behave like clean and prove nothing, so the server refuses to start.
export default () => {
  const mode = useRuntimeConfig().public.sampleMode
  if ((MODES as readonly string[]).includes(mode)) return
  console.error(`Unknown NUXT_PUBLIC_SAMPLE_MODE "${mode}". Use one of: ${MODES.join(', ')}`)
  process.exit(1)
}
