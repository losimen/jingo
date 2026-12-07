# jingo

Send a picture as sound, then watch it decode line by line. SSTV in the browser, with no backend.

**Live demo: https://losimen.com/jingo/**

<p align="center"><img src="docs/demo.gif" width="560" alt="Press play: the sound is decoded back into the picture, row by row"></p>

<p align="center"><sub>The line is the sound. The picture above it is decoded from that sound as it plays (sped up 2.5x).</sub></p>

jingo speaks Robot 36, a real SSTV mode: 320 by 240 in colour, in 36 seconds. What it plays can be
read by other Robot 36 receivers, and it can read theirs. More about SSTV:
https://www.sstv-handbook.com/

The picture on screen is never a copy of the original. Every row comes out of the decoder, which
reads the same samples that are playing.

## Project setup

```sh
yarn install
yarn dev
```

## Tests

```sh
yarn test
```

The tests encode a picture to samples, decode those samples, and compare the result with the
original. They also cover noise, a mismatched clock, joining mid-transmission and a signal that
cuts out.

## Build

For a site served from a subpath, set the base. The output goes to `dist`.

```sh
npx vite build --base=/jingo/
```

`yarn build` also runs the type check, for a build served from the root.

## How it works

- `src/sstv/encoder.ts` turns pixels into tones, with no breaks in phase, so the sound has no clicks.
- `src/sstv/demodulator.ts` reads the frequency of the sound at every sample.
- `src/sstv/decoder.ts` finds the header and the sync pulses, then reads each pixel from its slot in
  time. It takes samples in blocks of any size, so a file, a playing signal and the mic all share it.
- `src/sstv/samplePicture.ts` draws the built-in picture from maths, with no image file.
- `src/audio/pitch.ts` reads the pitch of the sound back through the same demodulator. That pitch is
  the line on the page: silent and from the real encoder at rest, live from the samples on air.
