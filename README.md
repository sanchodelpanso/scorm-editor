# SCORM Editor

A browser-based editor for **Articulate Storyline 360** SCORM packages (HTML5 output). It edits the published package directly, so you don't need the original `.story` file.

The whole editor runs in the browser and is a static site, so GitHub Pages can host it. Course files are never uploaded: the zip is unpacked and edited inside the browser.

## Use it

1. Open the site and drop a SCORM `.zip` onto the page (or click **Choose a zip file…**).
2. Edit the course.
3. Click **Export SCORM** to download `<name> (edited).zip`, ready to upload to the LMS.

Edits are saved in the browser as you go, so you can close the tab and continue later from the project list. Undo (⌘Z / Ctrl+Z) covers the current session. Browsers can clear stored site data (Safari does this after about a week without a visit), so export when you finish a round of edits.

It works in current Chrome, Edge, Firefox and Safari. Firefox private windows are not supported, because they don't allow service workers.

## What you can edit

| Area | What you can do |
|---|---|
| Slides | Rename, change length, play in the real Storyline player |
| Timeline | Drag when an object appears. Handles snap to phrase starts detected in the narration; hold Alt for free placement |
| Objects | Move by dragging, resize images, videos and web objects, bring to front or send to back, delete, Appear/Fade entrance |
| Text | Edit text with the course's embedded fonts (size, colour, bold, alignment, box), or add new text |
| Images | Crop, erase/fill, move part of an image, replace, add new images and divider lines |
| Narration | Replace audio (MP3), change its start time, swap audio between two slides |
| Videos | Freeze a frame for N seconds (so an animation step waits for the narrator), cut the end, restore the original |
| Web objects | Edit embedded images and HTML |
| Menu & player | Hide or rename menu entries, progress bar on or off (and whether learners can drag it), replay button |

Keyboard: Space plays/pauses the timeline, ⌘Z undoes, Delete removes the selected object, Escape deselects.

## Deploy to GitHub Pages

1. Push this folder to a GitHub repository. The `.gitignore` keeps course zips, PowerPoints, PDFs, `workspace/` and `output/` out of git.
2. In the repository, go to **Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/ (root)`, and save.
3. After a minute the editor is live at `https://<user>.github.io/<repo>/`.

There is no build step. `.nojekyll` tells GitHub to serve the files as they are. GitHub Pages on a free account requires the repository to be public; that is fine, because the repository contains only the editor, not any course.

## Run it on your computer

```sh
npm start        # serves the editor at http://localhost:4321/
```

This needs Node 18 or newer and has no dependencies. `BASE=/scorm-editor/ npm start` serves it under a sub-path, the way GitHub Pages does. The page must come from `http://localhost` or `https://`; opening `index.html` as a file does not work, because browsers don't run service workers there.

## How it works

- `js/zip.js` reads and writes zip files with the browser's built-in `CompressionStream`.
- `js/store.js` keeps each project's files in Cache Storage, one cache per project.
- `sw.js` is a service worker that serves those stored files to the editor and to the real Storyline player preview. It supports Range requests for audio and video.
- `js/provide.js` reads and writes Storyline's `globalProvideData` data files without running them.
- `js/course.js` holds the course model and all edit operations.
- `js/mp4.js` re-times videos **without re-encoding**: it rewrites the MP4 sample tables to hold a frame or cut the end. It handles H.264 with B-frames, and inserts silent AAC frames when a video has sound.
- `js/audio.js` decodes audio with Web Audio to get durations and detect phrase starts.
- `js/app.js`, `stage.js`, `timeline.js`, `texttool.js` and `imagetool.js` make up the user interface.

## Limits

- Only the base layer of each slide is edited. Other layers, triggers and quiz logic are left as they are.
- Text is pre-rendered, as Storyline does it. Letters that are missing from the course's embedded font subset fall back to a system font.
- Shapes and text cannot be resized by dragging; edit the text box width in the text editor instead.
- Video timing supports regular (non-fragmented) MP4 files, which is what Storyline publishes. A cut can keep one or two extra frames, because frames that later frames depend on must stay.
