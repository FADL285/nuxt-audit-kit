<script setup lang="ts">
import type { NuxtError } from '#app'

defineProps<{ error: NuxtError }>()
</script>

<template>
  <main data-page="error">
    <h1>Error {{ error.statusCode }}</h1>
    <p>{{ error.statusMessage }}</p>
  </main>
</template>
