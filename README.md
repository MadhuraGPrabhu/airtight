# Airtight

A daily bubble wrap puzzle for Reddit. Pop a bubble and its air pushes into the ones beside it. Feed a full one and it tears, and one tear ends your run.

![Airtight](docs/key-art.png)

**Play it:** [today's sheet on Reddit](https://www.reddit.com/r/popairtight_dev/) · [app page](https://developers.reddit.com/apps/popairtight)

## How it plays

1. Tap a bubble to pop it. Its air moves into the bubbles beside it.
2. Orange means full. One more puff and it tears.
3. A popped bubble is a hole, and holes vent air harmlessly.
4. One tear ends the run.
5. Clear a level to open the next, from 4x4 up to 8x8. Everyone gets the same five sheets each day.

![The board, previewing a blast before you commit](docs/board.png)

## Design decisions

- **The game never kills you with information it was hiding.** Hovering or focusing a bubble previews the whole blast: who takes the air, what tears, and what the chain takes down after that.
- **Every sheet can be cleared.** Sheets are built backwards from a random clearing order, so a flawless route exists by construction.
- **Difficulty is simulated, not guessed.** The generator plays each candidate sheet as a careful player and keeps searching for one that lands in the level's target band.
- **A bonus was cut because the simulation said so.** It was paying players for getting into trouble.
- **No image or sound files in the game.** Every bubble is CSS, and every pop is synthesised and pitched by how full the bubble was.
- **No state is carried by colour alone.** Fullness is also size, ring weight and a screen reader label. Keyboard focus gets the same preview as a cursor, and reduced motion, increased contrast and forced colours are honoured.

![The level map](docs/map.png)

## How it was made

Designed and directed by [Madhura Prabhu](https://madhuragprabhu.com), a product designer, for a Reddit hackathon in December 2026. The code was written with AI coding tools under her direction.

Built on Reddit's [Devvit](https://developers.reddit.com/) React starter, with React, TypeScript, Tailwind, Vite and Hono. The rules and sheet generation live in [`src/shared/puzzle.ts`](src/shared/puzzle.ts).

## Run it

Needs Node 24 and a Reddit developer account.

```
npm install
npm run login
npm run dev
```

## Licence

BSD-3-Clause. See [LICENSE](LICENSE).
