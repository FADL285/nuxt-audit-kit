<template>
  <div>
    <nav>
      <NuxtLink to="/en">Home</NuxtLink>
      <NuxtLink v-for="slug in FIXED_PAGES" :key="slug" :to="`/en/${slug}`">{{ slug }}</NuxtLink>
      <NuxtLink to="/en/products/0001">First product</NuxtLink>
    </nav>
    <NuxtPage />
  </div>
</template>
