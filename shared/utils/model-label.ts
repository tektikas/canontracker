// How a live model id reads in traces, Metrics and exports (c177c). Only Meta's own ids (`muse-*`, `meta/muse-*`) are "via Meta
// Model API"; any other id (a model served by another connection, e.g. aiproxy's) reads as the id alone. Recorded output is
// "AI" and handled by the callers. The customer-facing UI never names a model: this label is for site admins and provenance.
const MUSE_NAMES: Record<string, string> = { 'muse-spark-1.3': 'Muse Spark 1.3', 'muse-image-1.0': 'Muse Image 1.0' }
const bare = (id: string) => id.replace(/^meta\//, '')
export const isMetaModel = (id: string) => bare(id).startsWith('muse-')
export const liveModelLabel = (id: string) => isMetaModel(id) ? `${MUSE_NAMES[bare(id)] ?? id} via Meta Model API` : id
// A run, or a chunked transcription, can report several distinct answering models.
export const liveModelLabels = (ids: string) => ids.split(' + ').map(liveModelLabel).join(' + ')
