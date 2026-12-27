<script setup lang="ts">
// A list that loads more whenever its end comes into view, and never ends.
const { data } = await useFetch('/api/list')
const items = ref<string[]>(data.value ?? [])
const end = useTemplateRef<HTMLElement>('end')
let observer: IntersectionObserver | undefined

async function loadMore() {
  items.value.push(...(await $fetch('/api/list', { query: { from: items.value.length } })))
  await nextTick()
  // It only calls back when something changes, and the end may still be in view.
  if (!end.value) return
  observer?.unobserve(end.value)
  observer?.observe(end.value)
}

onMounted(() => {
  observer = new IntersectionObserver(([entry]) => {
    if (entry?.isIntersecting) loadMore()
  })
  if (end.value) observer.observe(end.value)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <main :data-page="$route.path">
    <h1>A list without an end</h1>
    <ul>
      <li v-for="item in items" :key="item" style="height: 60px">{{ item }}</li>
    </ul>
    <p ref="end">Loading more</p>
  </main>
</template>
