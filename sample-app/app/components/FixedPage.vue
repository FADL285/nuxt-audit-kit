<script setup lang="ts">
const props = defineProps<{ slug: string }>()

const { data, error } = await useFetch(`/api/pages/${props.slug}`)
const event = useRequestEvent()
if (error.value && event) setResponseStatus(event, error.value.statusCode ?? 500)
</script>

<template>
  <main :data-page="$route.path">
    <p v-if="error">This page could not be loaded.</p>
    <template v-else-if="data">
      <h1>{{ data.title }}</h1>
      <p v-for="text in data.paragraphs" :key="text">{{ text }}</p>
    </template>
  </main>
</template>
