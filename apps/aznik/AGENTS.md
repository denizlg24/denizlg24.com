# Aznik's website

Read by investors and engineers.

- **The chip's internals stay private**, here, in the pictures and in code comments. The pages already say all that may
  be said; a new technical claim needs the owner's word first.
- **Every figure says what it is**: a design target, or a cycle-accurate simulation. Nothing has been measured on
  hardware. The figures live in `lib/facts.ts`.
- **The chips are concept renders and say so.** The square code on the lids holds no data.
- **Copy** is technical and short. Never explain the page or its animation.
- The tiles are for the home and contact pages. Products show chips only.
- Messages go to the admin API's `/api/contact` with `source: "aznik"`. Release web before this site when the fields
  change: it drops the ones it does not know.
- Tile photographs are CC0 from Wikimedia Commons; the footer links to them. The lighting is `studio_small_09` from
  Poly Haven, CC0. `second.txt` is 17,000 Llama 3.1 tokens of Babbage; recount if it changes.
- `/privacy` states what is really stored, by whom and for how long. Change it with the contact fields, web's
  notifications or the log retention in `infra/observability`.
- `opengraph-image.jpg` beside each page is a screenshot of the running site at 1200 by 630. Retake them when the page's
  look or wording changes.
