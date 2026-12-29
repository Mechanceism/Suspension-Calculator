# Suspension Calculator

Design, check and tune a car's suspension, in your browser or as a Windows app. Lay out the arms and links in 3D, see what the geometry does through bump, roll and steering, then put the whole car through driving tests and let the optimizer find a better setup.

![The whole car in the Vehicle view, cornering at 0.75 g with the tires colored by how much of their grip they use](docs/images/vehicle.webp)

It works for anything with four wheels: a road car, an FSAE or formula car, a kart, a trophy truck, a UTV, a pickup towing a trailer, even a riding mower. You can start from one of these car profiles, model a car you already have, or design one from a few key dimensions.

## What it can do

- **Geometry**: camber, caster, KPI, scrub radius, trail, bump steer, roll centers, anti-dive and anti-squat, Ackermann and motion ratios, as numbers and as curves through travel and steering.
- **Many suspension types**: double wishbone, MacPherson strut, multilink, solid axle (4-link, 3-link with a Panhard rod or Watt's linkage, leaf springs), twist beam, single arm, no suspension (karts), or your own custom linkage. Pushrod and pullrod rockers too.
- **The whole car**: weight transfer, roll and pitch, anti-roll bars, aero, brakes, powertrain (with the driveshaft's torque reaction), an optional frame that twists, tires (including `.tir` files) and towing.
- **Driving tests**: build a course from straights, turns, hills, bumps and rough road. A simulated driver steers and works the pedals, and you get a time and a pass, warning or fail for each part.
- **Optimizers**: let the computer move the points you leave free, plus the springs, dampers, brakes and tire sizes, to meet your goals or set a quicker time. You decide what it may change.
- **Compare**: save snapshots and compare cars side by side, including how well each suits road, track, rally, drift, drag or towing.
- **A console, and your AI**: type commands to change anything in the design and run tests (or write JavaScript scripts with loops). Link an AI such as Claude Code or Claude Desktop to the console and ask it, in plain words, to build a car, set up tests and run them: you see everything it does, Undo takes it back, and you choose what it must ask first. It never sees your files.
- **A virtual wind tunnel**: run your car (a body from its sizes, or your own model from a file, Fusion or Blender) through its ride heights, yaw and roll in OpenFOAM, a free CFD program. The forces come back as the car's aero, each wing or part its own. It's optional: [docs/OPENFOAM.md](docs/OPENFOAM.md) says how to set it up.
- **Your CAD, live**: link Fusion 360 or Blender to the app. The hardpoints and dimensions follow the app as you work, and a point or parameter changed there changes the design here. The Corner sliders and test playback pose the suspension in your model, so parts you attach move with it.

## Getting started

You need [Node.js](https://nodejs.org/) 20 or newer.

```sh
npm install
npm start
```

That builds the app and opens it at <http://localhost:5173> in your browser.

To work on the code, use the development server instead (stop the other first: it has the same address). It reloads
as you edit, but plays tests back several times slower:

```sh
npm run dev
```

### As a Windows app

The same app can also run as a program of its own, with projects as files, a one-button wind tunnel setup and updates. No installer is published yet: [docs/DESKTOP.md](docs/DESKTOP.md) says how to build one.

## A quick tour

### 1. Choose how to start

When the app opens, it asks how you want to begin:

- **Design a car**: start from the key numbers (track, wheelbase, frame widths, ground clearance) and the points follow.
- **Model my car**: a setup wizard takes you through your car step by step, easy values first (tire sizes, weights, the corner-scale numbers, spring rates).
- **Just explore**: open one of the ten car profiles and play.

![The starting choice: Design a car, Model my car, or Just explore](docs/images/start.webp)

You can come back to this choice at any time with **File → New…**.

### 2. Shape one corner

**Design → One corner** is the workbench for a single corner. Click any part to edit it in the panel on the left. Drag a joint by its arrows, or type its position; values accept units, such as `5in` or `250 + 3in`. The travel, load and steering sliders at the bottom move the corner, and the results and curves on the right update as it moves.

![A supercar's front corner, with its arms, upright, tie rod and coilover](docs/images/corner.webp)

Useful tools on this page:

- **Measure** (<kbd>M</kbd>): the distance and angles between any two points. You can also type a new value to move one of them.
- **Locks** 🔒: lock what you've already built or bought, so the optimizer works around it.
- **Nodes**: switch the view from **3D** to **Nodes** to see the whole car as a node graph, like Blender's node editor: what feeds each corner, and inside each corner every part wired joint by joint. Click a node to pick that part. Wiring changes the car: drag the steering, the power steering, the brakes or the motor's drive to a corner and that corner gets it, or the drive through differentials you add (**Shift+A**); drag a wire off to take it away. Rename any node to keep track (double-click its title).
- **Panels by topic**: each side panel has a column of icons and shows one topic at a time. Click a part to see its settings, loads and strength together. Instructions are behind the ⓘ beside a title, ★ keeps a result in sight, and the search (Ctrl+K) finds settings, results, parts and commands.
- **Windows**: the page is a grid of windows: the 3D view, the inputs, the results, the nodes, Optimize and the rest. Drag one by its title (the view by the grip at its top) and guides show where it can go: beside another, into it as a tab, or floating. Any window can go on another screen. The **Window** menu has ready layouts, saves your own, and *Default* puts everything back.
- **Undo / redo**: <kbd>Ctrl+Z</kbd> / <kbd>Ctrl+Y</kbd>.
- **Help**: press <kbd>?</kbd> or **Keybinds** for every keyboard and mouse control.

### 3. See the whole car

**Design → Whole car** sets the whole car on its springs and tires. Corner it, brake it, accelerate it or steer it with the sliders, and see the loads, roll, pitch, roll centers and grip at each tire. The tires turn from grey through yellow to red as they use up their grip, or show their load instead. Force arrows show where each force acts.

The picture at the top of this page is the Whole car view.

### 4. Design from key dimensions

**Whole car → Key dimensions** draws the car like a spec sheet. Mark each dimension as **Known** (fixed), **Find it for me** (the optimizer picks it within a range) or **Not sure**. *How to measure* explains how to take each one on a real car with a plumb line and a tape. *Suggestions* says which to fix and which to leave free for your kind of driving.

![The Key dimensions page for an FSAE car, with front and side drawings](docs/images/key-dimensions.webp)

### 5. Drive it through tests

The **Tests** page drives the car through courses. A test is a chain of segments. Each segment has a speed, a path (straight, or a left or right turn) and a road (hills, banking, bumps, potholes or rough ground). Presets cover autocross, road driving, off-road, drift, towing, a drag strip and a rally stage.

A driver steers along the path and plans its braking and acceleration to the grip of the tires. The car can slide, lift a wheel, bottom out or spin, and each segment is marked as passing, a warning or failing. The **Dynamic** view builds the course in 3D and plays the run back with several camera choices. The track map shows the line the car actually drove.

Over time the tires warm up and cool down, and their grip follows their temperature once you choose a kind of tire (street to race slick) under *Tire grip model*. A test can set the air and track temperatures, and a drag launch can warm the rear tires with a line-lock burnout. The driver learns from each drive: it takes cold tires gently and, with aero on, plans for the wind it felt. In a drift test you choose how the driver starts each drift (handbrake, clutch kick or power over). The results show the drift angle the car can hold. Hard landings are absorbed by the bump stops (elastic, rubber or hydraulic). Past a set force the frame gives way and is reported as a failure.

The driver turns the steering wheel against the tires' forces with their own strength and hand speed, so a heavy steering slows them down or is pushed back. Each steered corner can have power steering, set in watts. Drifting can be switched off for a whole test or for a single segment. The results also plot the torque and power the car actually used against the driven wheels' rpm, for each test and for all of them together, so you can size a real drivetrain to match.

![An FSAE car partway through the complex autocross, with the course in 3D and the track map](docs/images/tests.webp)

### 6. Let the optimizer improve it

The **Optimize** tab has three optimizers. **Corner** tunes one corner's geometry. **Whole car** tunes every corner together for the load cases. **Tests** drives your tests, moves the design and drives them again, until they pass or get quicker. Pick goals and weights, choose which points and settings are free and how far they may move, and press **▶ Optimize**. You see each goal before and after and how far each point moved. Then you can apply the result, undo it, or discard it.

From the Tests page, *Optimize until it passes* and *Improve* work toward the tests themselves. They can also tune springs and dampers, size the brakes and choose tires. **For: All enabled tests** improves the car on every test at once, and is the default when two or more tests are ticked. *This test* improves only the one shown, and the others may get slower. Your choice holds until you reload the page, and the optimize log's first line says which tests it scores. *Search moves* sets whether the search moves single points, whole assemblies (the upright, an arm's pivots, the tie rod, the damper), single characteristics such as caster or camber gain, or a mix. **What the lap responds to** plots how the time changed with each characteristic. A test's *Vary the road* setting drives a slightly different road each round (and optionally a little more or less grip, or some wind), so the car isn't tuned to one exact road.

The **Device** menu at the top sets how many of your computer's cores the tests use at once and how much memory (RAM) the app may keep. It is saved in your browser, not in the project.

![The Optimize menu with the whole-car optimizer's goals and settings](docs/images/optimize.webp)

### 7. Compare cars

**Results** puts the cars you tick side by side. These can be saved snapshots, the current design, the car you started from, or any car profile. Each car gets its own color and a number (①②③), so you can tell them apart without the colors. A flag over each car in the 3D views shows its number, and hovering over a car shows its name. *Import…* takes several snapshot files at once, and the File menu's import prompt can add a project file as a snapshot instead of replacing your design. A snapshot's ⤒ makes it the design you're editing (you're asked first, and your current design can be kept as a snapshot). You can also **drop files anywhere** in the app: one dialog lists them, each with its own choice (open, model only, tests, snapshot, apply or skip), and with several project files you pick the main one or make them all snapshots. Snapshots with the same name are told apart by the time they were taken; double-click a name in the list to rename it. On **Tests**, *Run* drives only the cars and tests that don't have an up-to-date run yet, so ticking one more car runs just that car. A **Total** row adds up each car's times, and clicking a segment jumps the playback to it. Drag a car in the list, or use its ↑ ↓, to set the order: its place in the list is its number. The reference car (**ref**) is drawn solid and the others see-through over it; choosing another reference doesn't move it. Click a car's 👁 to hide it in the 3D views (faded while hidden). The current design is listed only when you add it with *Current design*, and its ✕ takes it off again, so you can compare a few snapshots on their own. With nothing ticked, *Corners* and *Vehicles* show the current design alone. The corner buttons under *Show* pick the corner, and **All** shows all four corners at once: four 3D views laid out as the car seen from above, and one chart per curve with a line for each corner. The Corner tab has the same **All** button.

![The current design compared with a road-car profile, drawn over each other](docs/images/results.webp)

The **Corners** view is *Design → One corner* for every car at once: the corner in 3D with the other cars drawn over it in their colors, the travel, load and steering sliders moving them all, and each car's results and curves side by side. Pick the corner, or tick *All four* to see every corner's table.

The **Character** view shows how each car's setup matches each kind of driving, such as autocross, circuit, road, rally, drift, drag or towing. Every characteristic is drawn against the range that's typical for each kind.

![Results → Character: how well each car suits each kind of driving](docs/images/results-character.webp)

## Saving your work

- **File → Save** (<kbd>Ctrl+S</kbd>) and **Save as** keep your project as a `.susp.json` file, with its model and tests. **Recents** lists projects saved in this browser.
- **Export / Import** can take the model and tests together, or either one alone.
- **Take snapshot** saves another version of the design to compare against later.
- **Import → Tire (.tir)** and **Import → Aero data** bring in tire models and aero data from other tools. Aero data can be a CFD sweep: forces and moments over ride height, yaw, roll and speed, with each part (a wing, the floor) as its own node. The **Aero** tab goes through it step by step: the shape, the mesh, the conditions to run for your car (exported for your own CFD too), and the run in OpenFOAM.
- **Export → Hardpoints CSV**, **Fusion 360 script** and **Blender script** take the points to other tools (the CSV imports too). **Linking → Blender…** or **Fusion 360…** keeps Fusion 360 or Blender in step both ways: download the add-in from that dialog, start it there, then **Copy code** and **Paste and connect**. The badge at the top right shows the link; its ⏸ pauses the poses going out.
- **Units** (at the right of the bar along the bottom): metric, imperial, or your own mix. Every value on screen follows this setting.

## The console and an AI

**Window → Console** opens a command line under the views. `help` lists the commands and Tab completes them. Every value in the node view has a path, such as `set car/body/mass 1250` or `set FL/part-uca/pt-ucaOut.y 330`. `results FL` reads a corner's characteristics, and `test add drag strip` then `test run 1` drive a test. Each command is one Undo step. Switch the box to **JavaScript** for scripts of your own (`await app.set(…)` in a loop, `app.results('FL')`).

**Linking → AI…** lets an AI use the same console:
1. Download the small link script from the dialog. It needs Node.js.
2. Add it to Claude Code with the line the dialog gives (or to Claude Desktop's config).
3. Ask the AI to link to the Suspension Calculator, and type the code it gives you.

Then ask in plain words: "make the rear a multilink and see what it does to the drag strip time". Its commands show in the console marked **AI**. You choose what it asks before doing: files only (the default), every change, or nothing. **Pause AI** stops it. It only ever sees what the commands give back. You can also let it run JavaScript scripts for long sweeps (off by default): each one waits in the console, its whole code shown, until you allow it.

## Learn more

- [docs/FEATURES.md](docs/FEATURES.md): every feature, in detail.
- [docs/MATH.md](docs/MATH.md): the math behind each result.
- [docs/OPENFOAM.md](docs/OPENFOAM.md): running your car in the OpenFOAM wind tunnel.
- [docs/DESKTOP.md](docs/DESKTOP.md): the Windows app: what it adds, building and publishing it.
- [docs/CHARACTER_SOURCES.md](docs/CHARACTER_SOURCES.md): where the typical ranges in Results → Character come from.
- [GOALS.md](GOALS.md): the project plan, what's done and what's next.

## Development

```sh
npm test                  # run the test suite (Vitest; about a minute; clears Vitest's cache first)
npm run engine            # build the simulation engine again after changing sim/ (needs Rust; docs/DESKTOP.md)
npm run test:engine       # the engine's own tests
npm run typecheck         # TypeScript type check
npm run build             # type check + production build to dist/
npm run compare:layouts   # print camber / roll center for the sample layouts
```

### Layout

| Path | Contents |
|---|---|
| `sim` | **The simulation engine (Rust): all the physics below, the drives and the optimizers.** Built into the desktop app, and as WebAssembly (`src/sim/sim.wasm`) for the page and the tests. The files of `src/core` below give its functions' names, types and descriptions |
| `src/sim` | How the page calls the engine: quick answers in the page, long work in the app or a worker |
| `src/core/math` | Geometry basics: vectors, rotations, planes and lines |
| `src/core/suspension` | Kinematics and characteristics for every suspension type |
| `src/core/vehicle` | The whole car: load transfer, brakes, aero, powertrain, frame, setup character |
| `src/core/tire` | Tire sizes, grip and the Magic Formula, `.tir` import |
| `src/core/tests` | Driving tests: course, speed plan, ride and handling over time, pass rules |
| `src/core/optimize` | Corner and whole-car optimizers, spring and damper rates, search |
| `src/core/setup` | Measuring a real car (setup wizard helpers) |
| `src/core/units` | Unit-aware value entry |
| `src/core/cfd` | The OpenFOAM wind tunnel: the car's shape, the cases, reading the forces back, STL / OBJ |
| `src/app` | The app (React + Three.js); it uses `src/core` only through its public functions |
| `src-tauri` | The desktop app's Rust program (files, windows, updates) |
| `src/examples` | Sample geometries |
| `scripts` | Command-line analysis scripts |
| `tests` | Vitest tests |
| `References` | The author's hand math and process notes |
| `docs` | Feature reference, math specification, sources, screenshots |

## License

Copyright (C) 2026 Chance Johnson.

Suspension Calculator is free software: you can use, study, change and share it, and host it as a website, under the terms of the [GNU Affero General Public License, version 3](LICENSE) (version 3 only).

In short: keep the copyright notice and the licence with any copy. If you share a changed version, or run one as a website or service that others use, you must make its source code available to them under the same licence.

It comes with no warranty: check any design it gives you before you build or drive it. See the [LICENSE](LICENSE) for the full terms.
