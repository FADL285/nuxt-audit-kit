<script setup lang="ts">
// Broken mode, 2 of 3: an error page instead of the content.
if (useRuntimeConfig().public.sampleMode === 'broken') {
  throw createError({ statusCode: 404, statusMessage: 'Planted error page', fatal: true })
}
</script>

<template>
  <FixedPage slug="faq" />
</template>
