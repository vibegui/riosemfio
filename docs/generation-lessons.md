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
`needs_review = 1` on wires/bare poles left, a changed place or quality < 5 (over-renovation is stored, not flagged: see v2 → v3). Nothing is hidden
or regenerated automatically: a human decides.

## v2 → v3 (2026-12-09, same day, after redoing 4 with v2)

v2 fixed the big one: the place stays the place. Before | v1 | v2 compares in the PR that shipped v3.

| Photo | v2 result | Lesson |
|---|---|---|
| 059820fb (Candidobenicio) | Same street, storefronts and layout kept, no median. One thin bare pole left on the left. | v2 works for "don't redesign". Bare-pole rule still not 100%. |
| 899b6644 (Cine Santa Teresa) | Brick, graffiti, curved lamp kept. Cables gone, but the wooden utility pole stayed (bare). | Same: bare poles survive on some photos. |
| de031276 (General Polidoro) | Ornaments and curved-arm lamp kept, wooden pole and cables gone. | Good. |
| 44c4e7c9 (Santa Teresa Street7) | Bare poles gone, lamps kept, but the bonde contact wire removed again; grey block artifacts beside the orange building. | "Keep the contact wire" in a list was not enough: v3 describes it (single wire above the rails, with its span wires and poles) and says why it stays. Untested yet: first try is edc3fef1 (also a bonde street). |

Critique calibration: on the 11 v1 results Jev's `over_renovated` was ≥ 0.81 on every photo, the excellent one too, and
0.78-0.93 on v2. It carries no signal, so it no longer sets `needs_review` (still stored). `same_place` did separate:
human-bad v1 results scored 0.22-0.51, human-good 0.64-0.87 (except 54360163 at 0.23). `bare_poles_remaining`
caught both v1 photos with bare poles (0.67, 0.85) but missed 899b6644 v2 (0.57, just under 0.6).
Jev has no question for "tram contact wire removed" and didn't notice it: if v3 still drops it, add one.

## v3 results (2026-12-09, 2 regenerations with `?force=1`)

| Photo | v3 result | Jev critique |
|---|---|---|
| edc3fef1 (Santa Teresa Street5) | Bonde contact wire, its span wires with insulators and the iron pole with the curved lamp kept. Facade cable bundles and the wooden telecom pole gone, no bare poles. Graffiti on the shutter, facades, plants, sidewalk litter all kept: same place. Best result for this photo so far (v2 had added trees, bins and lanterns). | quality 5, `wires_remaining` 0.73 (flagged), bare_poles 0.40, same_place 0.87 |
| 44c4e7c9 (Santa Teresa Street7) | Contact wire above the rails kept with a span wire. Wooden poles became two period cast-iron lampposts (the v2 rule allows it), no grey block artifacts. But the two curved-arm street lamps by the yellow house were removed, and a thinner pole stub with a couple of wires is left behind it. | quality 5, `wires_remaining` 0.78 (flagged), bare_poles 0.53, same_place 0.73 |

Lesson: describing the contact wire (what it looks like, why it stays) worked where listing it didn't: 2/2 kept it, so no
`tram_wire_removed` question was added. New problem: once the tram wires stay, Jev's `wires_remaining` reads them as
leftovers despite the "doesn't count" note (0.73, 0.78), so every good bonde photo gets `needs_review`. If that holds on
more bonde photos, tell Jev what the tram wiring looks like (one wire above the rails, span wires with insulators to
poles) or raise the bar for that flag. Street lamps can still disappear when poles are swapped for lampposts.
