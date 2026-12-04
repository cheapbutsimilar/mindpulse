# Graph engine heuristics

Everything here is plain Rust in `crates/mindpulse-core`, runs offline, and is
deterministic. It is a set of rules, not a language model. Defaults live in
`EngineConfig` (`src/graph.rs`).

## 1. Keywords (`text.rs`)

1. Split a chunk on whitespace and punctuation.
2. For each word, strip up to two layers of Korean endings: copulas
   (`입니다`, `이에요`, ...), then particles (`에서`, `으로`, `은/는/이/가`, ...).
   A short keep-list protects two-syllable nouns that end in a particle-like
   syllable (for example `회의`, `결과`, `속도`).
3. Drop predicates (words that end in verb or adjective endings), stopwords
   and the names of people who have spoken.
4. Adjacent surviving nouns form a noun phrase (`온보딩 튜토리얼`).

## 2. Match or spawn

`similarity = 0.5 * token Jaccard + 0.5 * character-bigram Jaccard`.

- `>= 0.6` against an existing node: reinforce it (`NodeUpdate`, weight and
  mention count go up, the chunk id is appended to `transcript_refs`).
- Otherwise: `NodeSpawn`.

## 3. Links

A touched node is linked (`EdgeLink`) to the node touched just before it
(within 4 s, one new link per node). Within one speaker turn the edge is
`Relates`. Across turns it takes the stance of the new turn: `Contradicts`
after a cue such as `하지만` or `근데`, `Supports` after a cue such as `동의`
or `맞습니다`. Labels with similarity `>= 0.25` are also linked. Repeats raise
the edge weight up to a cap.

## 4. Node kinds

A cue word (decision: `결정`, `하기로`; action; risk: `리스크`, `우려`) or a
trailing `?` (question) sets the kind of the last two nodes touched in that
sentence. Korean puts the verb last, so those are what the cue is about.
Everything else is a `Topic`.

## 5. Clusters

A node starts in its own cluster. When one of its edges reaches weight 2.0,
the node moves to the cluster that pulls it hardest: summed strong-edge weight
into the cluster divided by the square root of the cluster's size, so that one
cluster cannot swallow the graph. A change in membership or label emits
`ClusterForm`. The label is that of the heaviest member.

## 6. Split

A two-word phrase that contains the exact label of an existing one-word node
(`온보딩 퍼널` for `온보딩`) reinforces that node and is recorded as a facet.
A node with at least 5 mentions and at least 2 facets emits `NodeSplit`: up to
3 facets become child nodes linked to the parent.

## 7. Merge

Two nodes in the same cluster whose labels have character-bigram Jaccard
`>= 0.5` merge (`리텐션` and `리텐션율`), unless one label only adds a word to
the other (`가격` and `가격 정책`). `NodeMerge { a, b }`: `a`, the one with
more mentions, survives. Parent and child of a split never merge back.

## 8. Decay and prune

Every 5 s of meeting time, nodes idle for more than 40 s lose weight
(`x 0.82`, `Decay`). Below 0.35 a node is removed (`Prune`), except decisions
and actions, which stay at the floor.

## Known limits

- No morphological analysis. Unusual conjugations leak through as keywords,
  and homonyms are not told apart.
- Stance and kind detection is cue-word matching. Sarcasm, negation scope and
  long-range references are not handled.
- Tuned on the built-in script. Real meetings will need different thresholds.
