// A fact in plain words on every screen (c191): factText (shared/utils/fact-text.ts) with its time in the story calendar of the
// fact's own timeline, in the project's language (an attribute reads as its statement outside an English project, c191f).
// Never a predicate arrow.
export function useFactText() {
  const calendar = useStoryCalendar()
  const me = useMe()
  return (f: FactTextInput & { timeline_id?: string | null }) => factText(f, { time: label => calendar.factLabel(f, label) ?? label, language: me.value?.current?.project.language })
}
