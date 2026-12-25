# Film Recipes

A website with film simulation recipes for Fujifilm X cameras. Pick a recipe, plug the camera in with a USB cable, and send the recipe straight to a custom settings slot (C1–C7) from the browser. There's nothing to install.

- 35 popular recipes for X-Trans V cameras from [Fuji X Weekly](https://fujixweekly.com), credited and linked to each recipe's page, plus 18 originals; search, and filter by Popular, My recipes, Color or B&W and by any tag (Daylight, Night, Portrait, Warm, …), combining tags to narrow the list; the page shows how many recipes match
- Before/after previews of every recipe, rendered by a real Fujifilm camera from RAW files (drag to compare). Your own recipes and your own photos get a simulated preview, which stays on your device
- Make your own recipes, or paste one from a recipe website ("Paste recipe" reads the usual `Label: value` layout)
- Share a recipe as a link, or copy it as text
- Read what's on C1–C7, and save any slot as a recipe
- Before every send, the slot's old contents are saved, so you can undo
- After every send, every setting is read back from the camera and checked

Your recipes and backups stay in your browser (localStorage). Nothing is uploaded anywhere.

## Using it

1. Open the site in **Chrome** or **Edge** on a computer, or **Chrome on Android**. Safari and Firefox don't support WebUSB, so they can only browse.
2. On the camera: **Setup → Connection Setting → PC Connection Mode → USB RAW CONV./BACKUP RESTORE**.
3. Plug the camera in and press **Connect camera**.

On a Mac, macOS's photo importer (`ptpcamerad`) grabs the camera as soon as it's plugged in. Press **Connect** and the page shows "Camera is busy" and keeps waiting. Then run `killall -9 ptpcamerad` in Terminal. macOS restarts it and takes the camera back about a second later, but the page retries every 50 ms, catches the gap and connects by itself. You don't have to be quick.

### What's written

The slot's name, film simulation, grain, color chrome effect and FX blue, smooth skin, white balance with its shift (and colour temperature), dynamic range, highlight, shadow, color, sharpness, high ISO NR, clarity and monochromatic toning. Image size, quality and the slot's other settings are left as they are.

Not writable yet: **DR Auto** and **Auto (White Priority)** white balance. The camera codes for these haven't been worked out. When a recipe uses one, the app writes everything else and tells you what to set by hand. ISO and exposure compensation aren't part of a custom slot, so they're shown as advice.

### Cameras

The USB commands for custom slots have been confirmed on the X100VI by the FilmKit project. Other recent bodies that X RAW STUDIO supports should work. On connect, the app asks the camera whether it supports custom slots over USB. If a recipe uses a film simulation the camera doesn't have, the camera refuses that one setting and the app reports it.

## Run locally

```
npm start        # serves web/ at http://localhost:8000 (WebUSB works on localhost)
npm test         # encoder, parser, and the full write/verify/restore flow against a simulated camera
```

No build step: `web/` is the site as served.

## Camera-rendered previews

The published recipes' previews are the camera's own JPEGs. `render.html` uploads a RAF to the camera (the same RAW conversion X RAW STUDIO uses) and has the camera render it in standard Provia (the "before") and with every recipe, then saves the results and `manifest.json` into `web/samples/cam/`.

1. `npm start`, then open http://localhost:8000/render.html in Chrome, camera in **USB RAW CONV./BACKUP RESTORE** mode.
2. Connect, pick the RAFs, pick `web/samples/cam` as the folder, and press **Render all recipes**.

It skips renders that are already there and match the recipe's current settings, so after adding or changing a recipe, run it again and only that recipe is rendered. A recipe whose settings no longer match its render falls back to the simulated preview. The camera's converter doesn't take monochromatic toning over USB, so for B&W recipes that use it the page adds the toning afterwards.

## Host on GitHub Pages

Push this repo to GitHub, then go to **Settings → Pages** and set **Source** to **GitHub Actions**. `.github/workflows/pages.yml` publishes `web/` on every push to `main`. WebUSB needs HTTPS, which GitHub Pages provides.

## Code

| File | What it does |
| --- | --- |
| `web/js/fuji.js` | Custom-slot property codes, recipe ⇄ camera value encoding (pure, tested in node) |
| `web/js/camera.js` | PTP over WebUSB; read, write, verify and restore slots |
| `web/js/parse.js` | Reads pasted recipe text |
| `web/js/popular.js` | Popular recipes, with creator credit and source links |
| `web/js/recipes.js` | Original recipes |
| `web/js/preview.js` | Before/after previews: camera renders where there are any, otherwise film tables + white balance, tone, Color Chrome, grain |
| `web/render.html`, `web/js/render.js` | Renders the previews on a camera |
| `web/luts/`, `web/samples/` | Film-simulation colour tables (from FilmCam) and the preview photos; `samples/cam/` holds the camera renders |
| `web/js/app.js` | The page |
| `tests/fake-camera.mjs` | A simulated camera that speaks PTP, for tests |

## Credits

Not affiliated with Fujifilm. The custom-slot property codes and value encodings come from [FilmKit](https://github.com/eggricesoy/filmkit) (MIT), which worked them out from USB captures of X RAW STUDIO. See [NOTICE.md](NOTICE.md). The popular recipes were created by Ritchie Roesch and Fuji X Weekly readers (credited on each recipe) and are published at [fujixweekly.com](https://fujixweekly.com); the app shows their settings with a link back, and the descriptions are our own short summaries. The original recipes were written for this project. The RAW-conversion commands also come from FilmKit. Simulated previews (for your own recipes and photos) are approximations from colour tables fitted to Fujifilm JPEGs; the camera's own output will differ.
