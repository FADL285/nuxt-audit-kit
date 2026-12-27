<script setup lang="ts">
definePageMeta({
  middleware: () => {
    // Broken mode, 3 of 3: a page change that never finishes. Opening the address directly works.
    const broken = useRuntimeConfig().public.sampleMode === 'broken'
    if (broken && import.meta.client && !useNuxtApp().isHydrating) return new Promise(() => {})
  },
})
</script>

<template>
  <FixedPage slug="contact" />
</template>
