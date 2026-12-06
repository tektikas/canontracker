<script setup lang="ts">
// On the review queue: candidates whose wording isn't in the project's language (an older run, or a source in another
// language) are counted here, everyone can list them (Review's ?language=other: the same list the count and Re-phrase use), and
// editors can re-phrase them in place. Only the wording changes; the candidates stay pending. Live AI only.
const emit = defineEmits<{ changed: [] }>()
const me = useMe()
const editor = computed(() => canEdit(me.value))
const route = useRoute()
// On the list itself the link back to the whole queue is the filter note's.
const onList = computed(() => route.query.language === 'other')
const shown = ref(me.value?.current?.project.id ?? '')
const { data: state, refresh } = useFetch('/api/language', { key: 'review-language', lazy: true })
const busy = ref(false)
const error = ref('')
const done = ref('')
async function rephrase() {
  busy.value = true
  error.value = ''
  try {
    // The project this page was loaded for: if another tab switched the session since, the server refuses (409 PROJECT_CHANGED).
    const r = await $fetch('/api/language/rephrase', { method: 'POST', body: { expect_project: shown.value } })
    done.value = `Re-phrased ${counted(r.rephrased, 'candidate')} in ${r.language}.${r.left ? ` ${r.left} more next time.` : ''}`
    await refresh()
    emit('changed')
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <p v-if="done" class="notice info" role="status"><UiIcon name="check" :size="16" /><span>{{ done }}</span></p>
  <div v-else-if="state?.live && state.pending.other" class="notice info lang" data-test="language-notice">
    <span>{{ counted(state.pending.other, 'candidate') }} {{ state.pending.other === 1 ? 'isn’t' : 'aren’t' }} in {{ state.name }}, the project’s language.</span>
    <UiButton v-if="!onList" size="sm" variant="ghost" to="/review?language=other" data-test="language-show">Show them</UiButton>
    <UiButton v-if="editor" size="sm" :loading="busy" @click="rephrase">Re-phrase in {{ state.name }}</UiButton>
    <span v-if="editor" class="small hint">Only the candidate wording changes; names and quotes stay.</span>
    <NuxtLink v-if="editor && me?.current" :to="`/settings/projects/${me.current.project.id}#language`" class="small">Language settings</NuxtLink>
    <span v-if="error" class="field-error" role="alert">{{ error }}</span>
  </div>
</template>

<style scoped>
.lang { display: flex; flex-wrap: wrap; gap: var(--s-3); align-items: center; }
/* Space under the notice before the first candidate card (it sat flush on phones). */
.notice { margin-bottom: var(--s-3, 12px); }
</style>
