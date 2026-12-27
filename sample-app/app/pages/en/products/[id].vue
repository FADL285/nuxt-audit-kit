<script setup lang="ts">
const route = useRoute('en-products-id')

const { data, error } = await useFetch(`/api/products/${route.params.id}`)
if (error.value) {
  const { statusCode = 500, statusMessage } = error.value
  throw createError({ statusCode, statusMessage, fatal: true })
}
</script>

<template>
  <main v-if="data" :data-page="route.path">
    <h1>{{ data.title }}</h1>
    <p v-for="text in data.paragraphs" :key="text">{{ text }}</p>
    <NuxtLink :to="`/en/products/${data.next}`">Next product</NuxtLink>
  </main>
</template>
