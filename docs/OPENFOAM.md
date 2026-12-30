# Running your car in OpenFOAM

The app can put your car through a virtual wind tunnel with [OpenFOAM](https://www.openfoam.com), a free CFD program, and bring the forces back as an aero file (the *Aero* tab). This page says how to set it up and what the results mean.

None of it is needed to use the app. It is all in **Aerodynamics → CFD: run this car in OpenFOAM…**.

## What it runs

The app runs your car through its **sweep plan**. That plan is the same list of conditions as **Export sweep plan**: the design, the ride heights through half the travel, yaw (the air from the side) up to 10°, roll up to 2°, and the tests' fastest speed. Each condition is one OpenFOAM case (17 for a typical car).

- **The tunnel.** A box from 3 car lengths ahead to 7 behind, 2 to each side and 2.5 above. The road moves at the car's speed, and the wheels turn with it.
- **The car's shape.** It is one of these:
  - **A body from the car's sizes**: a rounded, closed body over its wheelbase, tracks and ride heights, with its own wheels and tires. It is there with no CAD at all, and is good for trends and for trying the process.
  - **Your model**: an STL or OBJ file, or the bodies you pick in Fusion 360 or Blender (with the live link on, press **From Fusion** / **From Blender**). It is placed in the car the way the live link places the car there, or in the app's own axes. Parts named *wheel*, *tire* or *rim* (or of a wheel's size, at a wheel) spin with the road. Otherwise the app's wheels are used. The section shows its size and how far its floor sits off the road, so you can see it's placed right.
- **The mesh.** Three levels:

  | Mesh | Cells (a small road car) | Iterations | Use it for |
  |---|---|---|---|
  | Coarse | about 0.1–0.2 M | 800 | Trying it out, and a first look at how the forces change. The numbers are rough. |
  | Medium | about 1.5–2 M | 1500 | Sweeps: how the forces change with ride height, yaw and roll. |
  | Fine | about 4–6 M | 2500 | The numbers to trust most. Hours a case. |

  Plan on about 2.5 GB of memory per million cells (Fine needed less: about 5 GB for 3 million, before its small cells under the floor).

  **Measured** (2026-12-27 to 29, the body from a small car's sizes, a 12-core Ryzen 9 3900X desktop, Ubuntu in WSL2, OpenFOAM v2512, cases on 11 cores):

  | Mesh | Cells | A case | The 17-case sweep | Memory | Disk a case |
  |---|---|---|---|---|---|
  | Coarse | 0.11 M | about 80 s (6 min on 1 core) | 23 min | under 1 GB | 38 MB |
  | Medium | 1.72 M | 1 h 15 min | about 21 h (worked out, not run) | about 4.5 GB (worked out) | 455 MB |
  | Fine | 4.21 M | 5 h 29 min | about 3.9 days (worked out, not run) | about 7 GB (worked out) | about 1.1 GB |

  **How close Medium is.** The same car at its design ride height, all settled:

  | Mesh | Drag area (m²) | Lift area (m²) | Pitch (m³) | Wall spacing on the body (average y+) |
  |---|---|---|---|---|
  | Coarse | 0.61–0.62 | 0.76–0.78 | −0.49 to −0.50 | 680 |
  | Medium before (no small cells under the floor) | 0.67 | 1.16 | −0.60 | 297 |
  | Fine before (no small cells under the floor) | 0.56 | 0.62 | −0.53 | 110 |
  | **Medium** (the app's own case) | 0.54 | 0.46 | −0.66 | |
  | **Fine** (the trial) | 0.53 | 0.47 | −0.59 | |

  The air under the floor makes most of the difference: it speeds up in the gap to the road, and its suction needs cells small enough to follow it. Without small cells there, Medium's lift was 2.5 times as much and Fine's 30 % more. Both now fill the gap with about twelve cells or more (none smaller than those on the car itself), from the road to just above the floor. The Fine case's box was set by hand, nearly the same as the app's. Medium came within 2 % of Fine on drag and on lift, and within 11 % on pitch, in about a quarter of the time. The cells there are the same size in every case of a sweep, so the cases compare fairly. Coarse doesn't have them, so its numbers stay rough.

  So: use **Medium** for sweeps and for most answers, and one **Fine** case at the design ride height as a check when the numbers matter. Two meshes agreeing is a good sign, not proof: a finer one still could move them, and whether the *changes* agree as well (with ride height, yaw and roll) hasn't been checked. This was one car, with the simple body made from its sizes; a detailed model may behave differently.
- **The result.** Each part's forces and moments are averaged over the last iterations. They come back as the six aero components (drag, side force, lift, and the roll, pitch and yaw moments) for each condition. Each part of your model (a wing, the floor) becomes an Aero node of its own. A case is **settled** when its averaged drag and lift are each within 2 % of the same number of iterations before them, so running on wouldn't change the answer. The forces swinging from one iteration to the next doesn't count: the wake behind a car is unsteady, and on a Coarse mesh the lift swings 4–13 % while its average holds within 2 %. The import names any case that didn't settle: give it more iterations or a finer mesh.

## Two ways to run it

### 1. Run the cases yourself

**Export the cases (.zip)** gives a folder for each case, a script that runs them all (`Allrun-all`) and a README. Copy it to a computer with OpenFOAM, then in an OpenFOAM shell:

```sh
cd this_car-cfd
sh ./Allrun-all
```

When they are done, press **Import results…** and pick that folder. Only each case's `caseInfo.json` and force files are read. A run can be imported part way through: the cases not run yet are listed and left out.

### 2. The linked runner

The runner is one Python 3 script (`sc_cfd_runner.py`, nothing else to install) that runs where OpenFOAM is. You link it to the app with a code, as with Fusion and Blender. The app sends it the cases, shows each one's progress (meshing, then the solver's iteration), and imports the results when you press **Import**. The runner keeps its queue in `~/sc-cfd`, so a long sweep carries on if the app is closed. Open the app again and link it to see where it got to.

## Setting up OpenFOAM

### In the desktop app: one button

Open Aero → Run and press **Set up Aero**, then **Install**. The app installs OpenFOAM's own Windows build (about 210 MB to download, 4 GB free while installing, about 1 GB after), tests it, and says *Aero ready*. No administrator, no restart, no code to type. It takes about a minute on a fast connection.

**Where it goes.** The window says where, and *Change…* puts either one somewhere else, such as another drive, before you press Install:
- **OpenFOAM** (about 1 GB): `C:\Users\<you>\AppData\Local\SuspensionCalculator`.
- **The runs** (about 40 MB a Coarse case, 0.5 GB a Medium one, 1 GB a Fine one): `C:\Users\<you>\sc-cfd`.

A folder of its own is made inside the one you pick, so taking OpenFOAM away again never touches anything else there. The runs are kept when it's taken away. To move OpenFOAM later, take it away (Windows Settings → Apps) and set it up again.

OpenFOAM can't work in a path with an apostrophe or a percent sign, or with letters from outside Windows' own language setting; the window says so and asks for another folder. Spaces, brackets, `&` and accents are fine (checked with a short car case: the same forces to the last digit).

The rest of this section is for the browser version, Linux, or an OpenFOAM of your own.

### The setup script (the easy way)

In the app, open Aero → Run → *Set up the runner…* and press **Download the setup for Windows** (`setup-openfoam.ps1`) or **for Linux** (`setup-openfoam.sh`).

- **Windows:** right-click the file and choose **Run with PowerShell**. If Windows won't run it, use `powershell -ExecutionPolicy Bypass -File setup-openfoam.ps1` in a terminal.
- **Linux** (Ubuntu or Debian): `bash setup-openfoam.sh`. It asks for your sudo password to install OpenFOAM.

It checks each step first and does only what's missing, so it's safe to run again:

1. **This computer.** Windows 10 2004 or newer, with virtualization turned on in the BIOS / UEFI (Intel VT-x or AMD SVM), and 10 GB free. If virtualization is off, the script says so; it can't turn it on.
2. **WSL2** (Windows). Installs it. Windows asks for administrator approval and then one restart. The setup starts again by itself when you sign in.
3. **Ubuntu in WSL** (Windows). Installs it (no administrator needed).
4. **A Linux user** (Windows). Makes one named after your Windows user and asks you for its password once (for `sudo` inside Ubuntu).
5. **ESI OpenFOAM.** Adds the repository from dl.openfoam.com and installs the newest `openfoamNNNN-default` (about 2 GB). On Windows it installs as root inside WSL, so no sudo password is needed.
6. **The runner.** Copies `sc_cfd_runner.py` into your Linux home folder and adds a shortcut: **Suspension Calculator CFD runner** in the Start menu (or your applications menu on Linux).
7. **A test case.** Runs OpenFOAM's pitzDaily tutorial for 5 iterations. If a program fails, the script shows the end of its log.

At the end it starts the runner, which shows the code to type into the app. The Windows script keeps a log in `%LOCALAPPDATA%\SuspensionCalculator\setup-openfoam.log`. Its options: `-Distro <name>` (the WSL distribution to use or install, default `Ubuntu`) and `-NoStart`.

**Measured** (2026-12-27, the desktop, Windows 11, WSL 3.0.5): against an Ubuntu that already had OpenFOAM, every step passed in 6 s. From nothing (a new distribution, `-Distro SC-Test`): Ubuntu, the user, OpenFOAM v2606 (the newest then) and the test in about 2 minutes on a fast connection. The Linux script from nothing, in another new Ubuntu: 81 s. The WSL install and its restart (step 2) haven't been run: this desktop already had WSL.

### By hand

The app uses **ESI OpenFOAM** (openfoam.com). Most people run it on Linux, or in WSL2 on Windows.

#### Windows: WSL2 (about 2–3 GB, one restart)

1. Open **PowerShell as administrator** and run `wsl --install`. Restart when it asks, then make a user name and password for Ubuntu when it opens. If Ubuntu doesn't open after the restart (`wsl -l -v` lists no distribution), run `wsl --install -d Ubuntu` in an ordinary terminal.
2. In the Ubuntu window:

   ```sh
   curl https://dl.openfoam.com/add-debian-repo.sh | sudo bash
   sudo apt-get install openfoam2512-default
   ```

   (`apt-cache search openfoam` lists the versions; take the newest.)
3. In the app, press **Download the runner**, then copy it into Ubuntu and start it:

   ```sh
   cp /mnt/c/Users/<you>/Downloads/sc_cfd_runner.py ~/
   python3 ~/sc_cfd_runner.py
   ```

4. It prints a code. Type it in the app (or copy it and press **Paste & connect**).

Keep the cases on the Linux side (the runner's `~/sc-cfd`, or `~/` for the zip), not under `/mnt/c`: they run much faster there.

#### Linux

Install ESI OpenFOAM from your distribution's packages (step 2 above, on Ubuntu or Debian), then run the runner as in steps 3 and 4.

#### Already have OpenFOAM?

The runner looks in `/usr/lib/openfoam`, `/opt` and `~/OpenFOAM`. If yours is elsewhere, start it with `--openfoam /path/to/openfoam2512`. The other options:

| Option | What it does |
|---|---|
| `--cores N` | Cores each case runs on (default: all but one). The app can change it while linked. |
| `--folder DIR` | Where the queue and cases go (default `~/sc-cfd`). |
| `--port N` | The port (default 47934). |
| `--host 0.0.0.0` | Listen beyond this computer's own address. Use it if the app can't reach a runner in WSL. |
| `--new-code` | A new pairing code (the code is kept between starts otherwise). |

| `--setup` | Windows: install OpenFOAM's native build (below), then run as usual. |
| `--app` | No window: messages go to `runner.log`, and it ends after 15 minutes with nothing to do. |
| `--code NNNNNN` | Use this pairing code. |
| `--uninstall` | Windows: take away what `--setup` installed. |

Docker isn't supported yet.

#### Windows without WSL (native OpenFOAM)

The runner can also use ESI's own Windows build of OpenFOAM, and install it itself: no WSL, no administrator, no restart. The desktop app's *Set up Aero* does this. By hand, with Python 3 on Windows, `python sc_cfd_runner.py --setup`:

1. downloads ESI's v2512 installer from dl.openfoam.com (197 MB; carried on if cut off) and checks it is exactly the expected file;
2. unpacks OpenFOAM and the Microsoft MPI that comes with it into `%LOCALAPPDATA%\SuspensionCalculator`, or the folder picked in the app (4 GB free while installing);
3. runs OpenFOAM's pitzDaily example for 5 iterations on 2 cores.

After that the runner finds it by itself. Take it away again with `python sc_cfd_runner.py --uninstall` (the cases you ran are kept).

**Measured** (2026-12-27, the same desktop and car, the Coarse design case on 11 cores): 83.5 s native against 76–83 s in WSL. Drag 292.4 N and lift 361.6 N, against 289.2 N and 368.6 N in WSL (292.7 N and 360.6 N there on one core), so within the runs' own spread. The whole install took 68 s on a fast connection.

## When something goes wrong

- **The app can't reach the runner.** Check that the runner is still running and printed a code. WSL2 normally passes 127.0.0.1 through to Windows (it did on Windows 11 without any option); if it doesn't, start the runner with `--host 0.0.0.0`.
- **The app says there is no runner on port 47934, but yours is running.** It is from before round 35, when the port was 47914 (which the AI link uses too). Download the runner again.
- **OpenFOAM not found.** Install it (step 2) or point the runner at it with `--openfoam`.
- **A case failed.** Hover over its count in the list to see the error. The case's folder has each step's log (`log.snappyHexMesh`, `log.simpleFoam`…).
- **A model leaks or fails to mesh.** Its parts need to be closed: no holes bigger than the cells near the car. The section names the parts that aren't closed. Close them in the CAD, or use the body from the sizes.
- **The numbers look off.** Check the model's size and floor line in the section. A model in the wrong units or axes sits in the wrong place: it may be below the road, or not the car's length. Coarse can be tens of percent out on the lift: use Medium, and check with one Fine case.

## What's safe

The runner only accepts the app's own case files (`system/`, `constant/`, `0.orig/`, `caseInfo.json`). It refuses anything that would run code: the `#include` family, coded function objects, `codeStream`, `systemCall`. It only listens on this computer (unless you start it with `--host`), and pairs with one app at a time by its code. The app's page has to come from this computer too.
