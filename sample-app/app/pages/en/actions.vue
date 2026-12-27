<script setup lang="ts">
// Things for a visitor to do. Nothing here is linked from the other pages, so that their size and
// what is measured on them stay the same.
const isMenuOpen = ref(false)
const isNoteOpen = ref(false)
const isHintOpen = ref(false)
const form = reactive({ name: '', email: '', topic: 'Order', message: '', agreed: false })
const answer = ref('')

async function send() {
  const { id } = await $fetch('/api/messages', { method: 'POST', body: form })
  answer.value = `Message ${id} was sent.`
}
</script>

<template>
  <main :data-page="$route.path">
    <h1>Things to do</h1>
    <button type="button" :aria-expanded="isMenuOpen" @click="isMenuOpen = !isMenuOpen" @keydown.esc="isMenuOpen = false">Menu</button>
    <ul v-show="isMenuOpen">
      <li><NuxtLink to="/en/shipping">Shipping costs</NuxtLink></li>
      <li><NuxtLink to="/en/faq">Questions</NuxtLink></li>
    </ul>

    <!-- A button without a name, and one that is no button at all. Both are common mistakes. -->
    <button type="button" data-testid="close-note" @click="isNoteOpen = false">
      <svg width="10" height="10" aria-hidden="true"><path d="M0 0L10 10" /></svg>
    </button>
    <div style="cursor: pointer" @click="isNoteOpen = true">Read the note</div>
    <p v-if="isNoteOpen">The note is open.</p>

    <p data-testid="hint" @mouseenter="isHintOpen = true" @mouseleave="isHintOpen = false">
      Move the mouse here<span v-if="isHintOpen">, and a hint appears</span>
    </p>

    <form @submit.prevent="send">
      <label>Name <input v-model="form.name" name="name" required ></label>
      <label>Email <input v-model="form.email" name="email" type="email" required ></label>
      <label>
        Topic
        <select v-model="form.topic" name="topic">
          <option>Order</option>
          <option>Delivery</option>
          <option>Something else</option>
        </select>
      </label>
      <label>Message <textarea v-model="form.message" name="message" /></label>
      <label><input v-model="form.agreed" name="agreed" type="checkbox" > I agree</label>
      <button type="submit">Send</button>
    </form>
    <p data-testid="summary">{{ form.name || 'Nobody' }} asks about: {{ form.topic }}</p>
    <p v-if="answer" role="status">{{ answer }}</p>
  </main>
</template>
