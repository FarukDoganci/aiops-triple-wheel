# AI Ops – Triple Wheel Examination

A minimal, browser-based tool for the oral final examination in the **AI Ops** module.
Three connected wheels decide

1. **Presenter** – who presents,
2. **Topic** – which topic area is presented,
3. **Questioner** – who asks the follow-up technical question.

Everyone has to stay attentive on both presentation days: every present student can be drawn as
questioner until the very last presentation, including students who have already presented.

- Plain HTML, CSS and vanilla JavaScript – **no framework, no build step, no dependencies**
- **No backend, no database, no cookies, no LocalStorage** – the exam state lives in memory only
- Manual **JSON export/import** to continue on the next day, **CSV export** for Excel
- Optimised for beamer / 16:9 screens

```
index.html   markup (setup screen, exam screen, dialog)
style.css    design (Swiss graphic design, subtle mechanics)
app.js       logic, SVG wheels, animation, sessions
render.yaml  optional Render Blueprint incl. strict security headers
tests/       unit tests for the selection logic (node --test, no dependencies)
```

---

## Running it locally

No installation is needed. Open `index.html` in a current browser (Chrome, Edge, Firefox or Safari).
Double-clicking the file works because the app loads no modules and makes no network requests.

To serve it over HTTP instead:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

---

## Running an exam

### 1 · Setup
1. Paste the student list, **one name per line** (copy and paste from Excel or Moodle works).
   Blank lines and extra spaces are removed. Duplicates are detected, and *Start* stays disabled until they are resolved
   (*Remove duplicates*, or add an initial if two people really share a name).
2. Untick the students who are **absent on Day 1**.
3. Optionally edit the topics, the number of presentation days (default 2) and the mode.
4. **Start new exam**, or **Load session** to continue a saved exam.

### 2 · Guided mode (default) – the central button leads through each round

| Step | Central button | What happens |
|---|---|---|
| 01 | **SPIN PRESENTER & TOPIC** | Presenter and topic wheels spin and lock. The presenter shows their own implementation of the topic. Everyone else listens and prepares a question. |
| 02 | **SPIN QUESTIONER** | Only after the presentation: the questioner wheel spins (presenter excluded). Question and discussion follow. |
| 03 | **COMPLETE ROUND** | The round is recorded and statistics are updated. The next round is ready. |

The **SPIN THIS WHEEL** buttons in the wheel hubs follow the same phase rules.
Corrections are available under *Overview → Controls*: re-spin a wheel (recorded in the history),
*Presenter absent → re-spin*, discard the open round, undo the last round.

### 3 · Free mode
Set in *Settings*. **SPIN ALL** spins every unlocked wheel. Each hub spins its own wheel.
Results can be **locked**, unlocked and re-drawn. The questioner can only be drawn once a presenter exists,
so presenter and questioner can never be the same person. Rounds are completed with *Complete round*
and marked as *free mode* in the history, together with any re-spins.

### 4 · Ending a day / Day 2
*Overview → Controls → End day* (or the central button once everybody present has presented) shows a
day summary and asks you to **save the session**.

On Day 2: open the app, **Load session**, choose *Start day 2* and confirm attendance.
Presentation status, question counts and topic distribution carry over across days.

> ⚠️ **Nothing is saved automatically.** Use **Save** (or Ctrl/Cmd + S) regularly. The badge
> *Unsaved · n rounds* in the top bar shows how much would be lost. Browsers warn before reloading or
> closing the tab while there are unsaved changes, but this is not reliable on every device (e.g. iOS).

### Keyboard shortcuts
`Space` central button · `O` overview · `F` fullscreen · `M` sound on/off · `Ctrl/Cmd + S` save session

---

## Fair selection – how the wheels decide

Draws use `crypto.getRandomValues()`. **Each segment's size equals its exact selection probability**.
Options that cannot be selected are not shown on the wheel. The result is drawn first, then the
wheel is rotated so that the drawn segment stops under the pointer. After every spin the app checks
that the segment under the pointer is the drawn one. If it is not, the draw is rejected.

| Wheel | Rule |
|---|---|
| **Presenter** | Uniform draw among present students who have not presented yet (without replacement). Everyone presents exactly once. |
| **Topic** | Balanced cycles: uniform draw among the topics drawn least often so far. Every topic appears once before any topic repeats, and at a cycle boundary the previous topic is skipped, so a topic never appears twice in a row. |
| **Questioner** | Weighted draw among all present students except the presenter: |

```
weight = 1 / factor^(questions asked so far)  ×  (bonus, if the student has already presented)
```

Defaults: *Question weight factor* **2.0**, *Presentation bonus* **1.5**. Both can be changed in Settings
(factor 1–4, bonus 1–3). Every present student who is not presenting always has a weight above zero,
so nobody is excluded because of earlier participation.

Absent students are excluded from both person wheels for that day.
Statistics are only updated on **Complete round**, and spins are blocked while a wheel is turning.

---

## Files

**Session (JSON)** – complete state: schema version, export time, students with IDs, attendance per day,
round history (presenter, topic, questioner, day, mode, re-spins), current day, open round and settings.
A human-readable `derived` block is included for information. On import it is ignored and all statistics
are recomputed from the history. Imported files are validated strictly, and invalid files are rejected
without touching the current state.

**Statistics (CSV)** – UTF-8 with BOM, semicolon-separated (opens directly in Excel with Swiss or German settings):
name, attendance per day, presentation status, day, round and topic, questions per day and in total.

> Session and CSV files contain personal data. `.gitignore` keeps `*.json` and `*.csv` out of the repository.
> Never commit real student lists.

---

## Privacy

All data is processed only in the browser tab. The app loads no external fonts, scripts or trackers
and sends nothing over the network. When deployed with `render.yaml`, the header
`Content-Security-Policy: connect-src 'none'` makes network requests from the page technically impossible.

---

## Deployment on Render (free static site)

1. Push this folder to a GitHub repository (`index.html` must be in the repository root).
2. On <https://dashboard.render.com> choose one of these:
   - **New → Blueprint**, then select the repository. `render.yaml` sets everything up, including the security headers.
   - Or **New → Static Site**, then select the repository, and use:
     - **Build Command:** *(leave empty, or `echo ok`)*
     - **Publish Directory:** `.`
3. Every push to the default branch redeploys automatically.

No backend, environment variables or build tools are required.

---

## Development & tests

The selection logic in `app.js` (`Logic`) consists of pure functions without DOM access and is tested with
Node's built-in test runner (Node ≥ 18, no packages):

```bash
node --test tests/logic.test.js
```

The tests cover parsing and duplicates, the weight formula, segment geometry (the drawn segment always ends
under the pointer, checked over 20,000 random cases), a Monte Carlo frequency check, presenting exactly once,
topic balance, the phase state machine, attendance, undo, multi-day flow, JSON round trip and validation, and CSV escaping.
