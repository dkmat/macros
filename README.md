# Macros

A private calorie and protein tracker that installs on your iPhone home screen.
No accounts, no subscription, no server, no data leaving your phone.

- **Cost:** ₹0 / $0, permanently. Nothing here has a paid tier.
- **Stack:** plain HTML, CSS and JavaScript. No Node, no npm, no build step.
- **Storage:** IndexedDB on the device, mirrored to localStorage.
- **Offline:** a service worker caches the whole app, so it opens on a plane.

---

## What it does

**Today** — pick any date, log food into Breakfast / Lunch / Dinner / Snacks.
Two rings track calories and protein against your goals; carbs and fat show as
bars underneath. Tap any logged item to change the amount, move it to another
meal, or delete it. An empty meal shows a `↻` button that copies that same meal
from yesterday.

**Adding food** — search the built-in database, then set the amount in grams,
millilitres, or a named portion ("1 roti", "1 scoop", "1 breast"). The picker
previews the macros live before you commit. Anything you have logged before
appears at the top under **Your usual**, pre-filled with the amount you used
last time, so re-logging a regular meal is one tap. Long-press one of those
rows if you want the full picker instead.

To back out without logging anything: **Cancel** at the top of the sheet, a
swipe down on the sheet's handle, or a tap on the dimmed strip above it. The
sheet tracks the visible viewport, so Cancel stays reachable with the keyboard
open.

**Foods** — every food in the app, searchable. Add your own, or tap any
existing food to correct its numbers. A food is measured by **quantity** (the
default: enter nutrition for one serving - 1 bar, 1 piece - and log 1, 2 or
0.5 servings), or by grams / millilitres (enter per 100 g, or per serving of a
given weight, which is then saved as a one-tap portion). Switching an existing
food to quantity turns its first portion into the serving, so its numbers carry
over. Editing a built-in food shadows it with your version.

**History** — the last 60 logged days with 7-day averages for calories and
protein. Tap a day to jump to it.

**Settings** — daily goals, JSON export/import, and erase-everything.

---

## The food database

`foods.js` ships with 224 foods, each with calories, protein, carbs and fat per
100 g (or 100 ml), plus sensible portion shortcuts.

Values come from **USDA FoodData Central**, which is US-government public
domain and free to redistribute, for generic whole foods; Indian staples and
homestyle dishes use commonly published composition values.

Two honest caveats:

- Numbers for **cooked dishes** (dal tadka, butter chicken, biryani) are
  estimates. Real recipes vary enormously, mostly in how much oil goes in.
- **Branded and restaurant items** are not in here at all.

Both are fine, because editing is built in. When you find something wrong, tap
the food and fix it — your version is what gets used from then on. For packaged
food, read the label and add it once as a custom food with the pack as a
portion.

If you later want a barcode-scale database, [Open Food Facts](https://world.openfoodfacts.org)
is free and open (ODbL) with a public API and downloadable dumps. It is a much
bigger dependency than this app needs, which is why it is not wired in.

---

## Putting it on your iPhone

You need a free GitHub account. Total time: about ten minutes, once.

### 1. Create the repository

On [github.com](https://github.com), create a new **public** repository called
`macros`. Leave it empty — no README, no .gitignore.

> It has to be public. GitHub Pages from a *private* repo requires a paid plan.
> That is fine here: this repository holds only the app's code. Your food log
> never goes into git — it lives in your phone's storage and nowhere else.

### 2. Push this folder to it

From `D:\Personal\fitness_app`, replacing `YOUR-USERNAME`:

```bash
git remote add origin https://github.com/YOUR-USERNAME/macros.git && git branch -M main && git push -u origin main
```

### 3. Turn on GitHub Pages

In the repo: **Settings → Pages → Build and deployment**. Set Source to
*Deploy from a branch*, branch `main`, folder `/ (root)`, and Save. After a
minute or two your app is live at:

```
https://YOUR-USERNAME.github.io/macros/
```

### 4. Install it

Open that URL **in Safari** on your iPhone — this step does not work in Chrome
or any other iOS browser. Then **Share → Add to Home Screen → Add**.

You now have a Macros icon. Opening it gives you a fullscreen app with no
browser chrome, and it works with no signal.

---

## Backups — please read this one

Your log lives only on this phone. There is no cloud copy, which is exactly why
it is free and private, and it means **you** own the backup problem.

Data survives normal use, reboots, and iOS updates. Home-screen web apps get
their own storage, exempt from the 7-day eviction Safari applies to ordinary
websites. But it **is** lost if you delete the home-screen icon, erase the
phone, or reset Safari data.

So: **Settings → Export backup** every few weeks. It saves a `.json` file you
can keep in Files or iCloud Drive, or mail to yourself. **Import backup** merges
it back — on a new phone, or after an accident. Merging is by record id, so
importing an old backup never destroys newer entries.

---

## Changing the app later

Edit the files, then bump `CACHE` in `sw.js` (`macros-v1` → `macros-v2`) so
installed copies pick up the new version instead of serving the old one from
cache. Commit and push; GitHub Pages redeploys in about a minute.

To preview locally before pushing:

```bash
python -m http.server 8765
```

Then open `http://localhost:8765`. A plain `file://` open will not work —
service workers and IndexedDB need a real origin.

### Where things live

| File | Purpose |
| --- | --- |
| `index.html` | App shell and static markup for the four tabs |
| `app.js` | All logic: storage, rendering, the add/edit sheets |
| `foods.js` | The seed food database |
| `styles.css` | Styling, dark theme, iOS safe-area handling |
| `sw.js` | Service worker — offline caching |
| `manifest.webmanifest` | Icon, name, standalone display mode |
| `icons/` | Generated PNG icons |

---

## Not included

No barcode scanning, no photo recognition, no weight or workout tracking, no
sync between devices. Sync in particular is the one that would cost money or
require an account; on-device storage plus JSON export was the deliberate
trade for keeping this free and private.
