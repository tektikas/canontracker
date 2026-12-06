import type { InternalApi } from 'nitropack/types'

// The project's timelines (server/utils/timelines.ts), shared under one key: main first, then branches with their branch point.
// A project without branches has main only, and every timeline control stays hidden.
export type TimelineItem = InternalApi['/api/timelines']['get']['timelines'][number]
export const useTimelines = () => useFetch('/api/timelines', { key: 'timelines', transform: r => r.timelines, default: () => [] as TimelineItem[] })
export const refreshTimelines = () => refreshNuxtData('timelines')
export function useTimelineNames() {
  const { data } = useNuxtData<TimelineItem[]>('timelines')
  const branched = computed(() => (data.value?.length ?? 0) > 1)
  const name = (id?: string | null) => data.value?.find(t => t.id === (id ?? 'main'))?.name ?? 'Main timeline'
  return { timelines: computed(() => data.value ?? []), branched, name }
}
