# Baseline answer key

Write the key **before viewing AI output**. Use 5–10 must-have items per document, from the text alone. Keep one revision pair out of all baseline inputs. The draft [Ashbell key](ashbell.draft.json) is a source-authored example, not an owner-approved gold set.

Copy its JSON shape and validate against [answer-key.schema.json](answer-key.schema.json). Paths are relative to the key. Record the source's SHA-256; the runner refuses changed sources. Keep this template and the JSON together when preparing an owner-reviewed key.

| Field | Fill in before the first run |
| --- | --- |
| Key ID / author | Stable ID, author, date in notes; `written_before_output: true` is an author's attestation |
| Document ID / filename / sha256 | Stable short ID; relative path; `sha256sum <file>` |
| Type / state | `works` with `draft`, `finished`, or `published`; `world`, `research`, `notes` with null state |
| Instructions | `[""]` for empty box; `["Create only X's entity."]` for filled; both strings to run both modes independently |
| Must-have (5–10) | ID, entity, optional entity aliases, fact in plain words, verbatim short `quote` or paragraph anchor, optional equivalent statement `variants` |
| Known non-facts | ID, entity, plainly stated unwanted fact, reason; these must NOT appear |
| Author decisions | Missing notes with no supporting passage. They are new author decisions, excluded from recall |
| Held back | ID, before and after file paths, reason; neither version can also be a baseline input |

Example item (replace with your source):

```json
{"id":"role", "entity":"Ves Calloway", "aliases":["Ves"], "statement":"Ves Calloway is a caravan scout for the Red Mule Caravan.", "quote":"Ves Calloway is a caravan scout for the Red Mule Caravan"}
```

Run on an isolated **local live-mode server**, with its own temporary working directory/database (never the checkout's application data):

```sh
node scripts/baseline.mjs http://localhost:4386 docs/baseline/ashbell.draft.json --db /absolute/path/to/isolated-server/.data/storybible.db --runs 2 --out .orka-evidence/c186/baseline
```

The command creates a throwaway account/studio and a fresh project for **each** run; it never accepts facts. It saves the frozen key, per-run JSON (source hashes, raw returned proposals, trace metadata, every judgment), and comparison JSON. Failure exits nonzero and saves a failure artifact. Live calls can incur cost. This is a manual tool, never a CI gate.

MCP: supply `--token env:BASELINE_TOKEN` (a full token is needed to import) and `--db` on the machine hosting the isolated server. Tokens are bound to projects and cannot create one: prepare a fresh empty project/token for each run and repeat `--token env:BASELINE_TOKEN_2` for run 2. The runner refuses reused or nonempty projects. Never put token values in shell history. All writes use MCP, including imports; trace reads are local and read-only because MCP deliberately has no model-call access.

Current adapter: c169 `POST /api/documents/<id>/entity-proposal` / MCP `ct_entity from_document`, one entity, empty instruction only. Filled instructions fail **before** any upload or model call. Type/state are key metadata only on this pipeline; imports use `reference` to avoid unrelated automatic extraction. The result explicitly records this. Replace `legacyAdapter` in the runner when c180/c182's types, name selection and instruction-aware contract land; do not claim this measures those paths today.

Scoring (`baseline-match-v1`): entity/alias equals subject or object after Unicode/case/punctuation folding; quote must be verbatim in source and overlap the key anchor by ≥60% of the smaller content-word set; statement must be exact or have both content-word Jaccard and ordered-token longest-common-subsequence / maximum length ≥0.72, with identical ordered numeric (including written English numbers) and polarity/time/claim markers. This guards against reversed actor/recipient and swapped time bounds. Variants must be equivalent and written before output. Known non-facts are checked first (entity + statement; no quote required). A matching quote **alone** proves nothing. One proposal matches at most one item; repeated correct proposals count toward precision but each must-have counts once toward recall. Items are scored separately for each instruction.

**Confirmed precision** = matched-correct / all returned proposed facts. Unjudged proposals stay in that denominator, are listed individually, and are not called incorrect: this is a conservative automated estimate, not a human semantic verdict or an exhaustive precision gold set. Recall = distinct matched must-haves / keyed must-haves. Zero proposals gives precision `n/a`, recall 0. Server-dropped/off-topic facts are reported separately and excluded: this evaluates the grounded proposals a reviewer receives, not raw provider output. A missed paraphrase may be unjudged; a high lexical overlap is not a proof of entailment. Inspect the judgment evidence before interpreting changes.

Two runs print matched-item agreement (including jointly missed items), exact normalized proposal Jaccard (subject, object, statement, quote, predicate, value and time), and absolute precision/recall deltas in percentage points. Observed margins are measurements, not a reproducibility guarantee. The command also reports the maximum per-document margin; no pass threshold is invented after seeing output. Different model/prompt versions refuse comparison.
