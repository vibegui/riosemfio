# Generation lessons

What the image model got wrong, and the `GENERATE_PROMPT` rule (src/core.ts) each mistake became.
Before changing the prompt, read this. When a result is flagged (`needs_review`, or a human says it's off),
add a line here, then bump `PROMPT_VERSION` with the prompt change so `gen_prompt_version` keeps results comparable.

## v1 → v2 (2026-12-09, Wikimedia Commons batch)

| Photo | What went wrong in v1 | Rule in v2 |
|---|---|---|
| ae9b92ad (Santa Teresa Street6) | Nothing: wires gone, same street. The reference for "good". | — |
| 44c4e7c9 (Santa Teresa Street7) | Two bare poles left standing; the bonde's overhead contact wire was removed. | Poles that only carried cables go too (or become a period cast-iron lamppost), never bare poles. Keep tram rails and contact wire: identity, not clutter. |
| edc3fef1 (Santa Teresa Street5) | Two bare poles left; graffiti erased. | Same pole rule; keep graffiti and murals. |
| de031276 (General Polidoro) | Facade ornaments "restored"; curved-arm street lamp removed. | Don't renovate facades; keep existing street lamps. |
| 899b6644 (Cine Santa Teresa) | Exposed brick and graffiti erased: the building looks renovated. | Keep exposed brick, peeling paint, stains, graffiti. |
| 059820fb (Candidobenicio) | Storefronts redone, median, trees and lane markings added: a different street. | Don't redesign the street (no new medians, lanes, planted strips); keep storefronts and signs. Extra touches: at most one or two small ones, only if they don't change the look. |

General: v1 asked for "restored facades, tidy signage, street trees" and the model took it as license to renovate.
v2 says "change as little as possible" first, and lists what must stay.

Self-critique: after every generation Jev compares original and edited (`CRITIQUE_QUESTIONS`) and sets
`needs_review = 1` on wires/bare poles left, a changed place, over-renovation or quality < 5. Nothing is hidden
or regenerated automatically: a human decides.
