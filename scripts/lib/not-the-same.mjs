// Bulk accept leaves out candidates with an open duplicate hint (dup_with). A probe that accepts a whole sample first answers
// "Not the same" for every hinted pair, as a person would. `post(path, body)` sends as an editor; `facts`: the pending list.
export async function notTheSame(post, facts) {
  let n = 0
  for (const f of facts) for (const other of f.dup_with ?? []) if (f.id < other) { await post('/api/facts/duplicates/dismiss', { a_id: f.id, b_id: other }); n++ }
  return n
}
