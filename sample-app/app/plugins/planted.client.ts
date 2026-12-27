// The planted browser leak: a removed element that is still referenced, with a listener that
// holds on to data. It adds JavaScript heap, DOM nodes and an event listener per visit.
function detachedElement() {
  const values = heapFiller()
  const list = document.createElement('ul')
  for (let index = 0; index < 20; index++) list.append(document.createElement('li'))
  list.addEventListener('click', () => console.log(values.length))
  return list
}

export default defineNuxtPlugin(() => {
  const mode = useRuntimeConfig().public.sampleMode as Mode
  const keep = createKeeper('browser', mode, detachedElement)
  useRouter().afterEach((to, _from, failure) => {
    if (!failure) keep(to.path)
  })
})
