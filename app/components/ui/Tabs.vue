<script setup lang="ts" generic="T extends string">
defineProps<{ items: { value: T, label: string, count?: number }[] }>()
const model = defineModel<T>({ required: true })
// Tabs scroll sideways on narrow screens instead of wrapping; a fade on a cut edge says there are more, and the selected tab stays in view.
const list = ref<HTMLElement>()
const { more, check } = useOverflowMore(list)
</script>

<template>
  <div class="tabs-wrap" :class="{ more }">
    <div ref="list" class="tabs" role="tablist" @scroll.passive="check">
      <button
        v-for="t in items" :key="t.value" type="button" role="tab"
        :aria-selected="model === t.value" @click="model = t.value"
      >
        {{ t.label }}<span v-if="t.count != null" class="tab-count">{{ t.count }}</span>
      </button>
    </div>
  </div>
</template>
