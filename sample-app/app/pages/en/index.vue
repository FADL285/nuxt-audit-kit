<template>
  <main :data-page="$route.path">
    <h1>Sample shop</h1>
    <ul>
      <li v-for="number in 20" :key="number">
        <NuxtLink :to="`/en/products/${productId(number)}`">Product {{ productId(number) }}</NuxtLink>
      </li>
    </ul>
  </main>
</template>
