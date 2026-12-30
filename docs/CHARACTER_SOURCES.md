# Setup character: where the reference ranges come from

Results → *Setup character* sets each axle's characteristics against the ranges typical for each kind of driving.
Round 6 (H4) checked those ranges against published sources. This page shows, for each characteristic, which ranges
rest on a source and which are judgment. The values themselves are in `src/core/vehicle/character.ts`
(`DEFAULT_REFERENCES`), and the short notes the app shows on hover are in `REFERENCE_SOURCES`.

**How much rests on sources.** Only a few numbers are published as typical values:

- **Primary source** (read in full): ride frequency.
- **Textbook values as quoted elsewhere:** KPI and roll-center height.
- **Secondary sources** (setup guides, student design reports, forums, often in disagreement): caster, static camber, the
  front roll-stiffness share and the anti-geometry.
- **Judgment:** toe, camber gain and ride height, and the off-road, drag and towing columns for most rows.

**Estimates are kept, marked ≈** (round 11, M1). A ballpark is better than no reference, so the judged ranges stay,
and the app marks each one with ≈ (a hatched band; ≈ in its hover line, before its *within* dot and in the range
editor). Which defaults count as sourced is `SOURCED` in `src/core/vehicle/character.ts`, following the *Used for*
column below; a range you edit is yours and loses its ≈.

**The ranges are a guide, not a target.** The optimizer doesn't aim for them. It moves the free coordinates for its goals
and the tests, within its *Limits* (which a kind's ranges can be: *Use as limits*, round 39), so an optimized car can sit outside a kind's ranges and still be a good car of
that kind.

**Why an autocross-optimized car can fall outside the autocross ranges.** Before round 6, one kind, *Autocross / track*,
covered both a road-based car at an autocross and a formula / high-downforce car. Its 2–3.5 Hz ride frequency fits
high-downforce cars, not a non-aero autocross car (OptimumG: 1.5–2.0 Hz). It's now split in two: **Autocross
(road-based car)** and **Circuit / formula** (Formula Student included). The default car (300 kg, ~3.1–3.3 Hz, low
roll centers, 6° KPI) is a formula-style car. Its static camber and caster are inputs (0 until set), and the optimizer
only moves them when they are freed as adjustments.

## Sources and what they give

| Characteristic | Source | What it says | Used for |
|---|---|---|---|
| Ride frequency | **OptimumG, *Tech Tip: Springs & Dampers, Part One*** (M. Giaraffa) — [PDF](https://optimumg.com/wp-content/uploads/2020/01/SpringsDampers_Tech_Tip_1.pdf) | "0.5 - 1.5 Hz for passenger cars; 1.5 - 2.0 Hz for sedan racecars and moderate downforce formula cars; 3.0 - 5.0+ Hz for high downforce racecars"; "A common split is 10 – 20% front to rear" (rear higher, for a flat ride); some race cars run the front higher | Road 0.9–1.5 / 1.0–1.7 Hz; autocross 1.5–2.2 / 1.5–2.4 Hz; circuit / formula 2–4 Hz |
| Ride frequency (Formula Student) | A Formula Student suspension design report, via search excerpts (one of e.g. [ICMIME 2019](http://icmime-ruet.ac.bd/2019/DIR/Contents/Technical%20Papers/Applied%20Mechanics/AM-1.pdf), [ResearchGate](https://www.researchgate.net/publication/363196220_Design_of_suspension_system_for_formula_student_race_car); not read in full) | "a ride frequency of 2.5 Hz as in the case of most FSAE … vehicles" | Circuit / formula includes 2.5 Hz |
| KPI | **Gillespie, *Fundamentals of Vehicle Dynamics*** (SAE 1992), as given in a course lecture — [IIT Hyderabad ME5670 L3](https://people.iith.ac.in/ashok/VD/VD_L3_2015.pdf) | "0-5 degrees for trucks and 10-15 degrees on passenger cars" | Road 10–15° (was 8–15°). Towing / utility left at 8–15° (light trucks with independent fronts, not heavy trucks) |
| KPI, caster, roll center, camber (Formula Student) | Formula Student design guides, as summarized in search results (KTH thesis, A. Theander, *Design of a Suspension for a Formula Student Race Car*, TRITA-AVE-2004-26, not read in full) | KPI 0–8°, caster 3–7°, static camber adjustable 0 to −4°, front roll center 0–50 mm; one report: −1.5° front camber, 22 mm front roll center | Circuit / formula: KPI 0–8°, caster 3–8°, front roll center 0–50 mm, camber −3 to −0.5° |
| Roll-center height | **Reimpell, Stoll, Betzler, *The Automotive Chassis: Engineering Principles*** (2nd ed.), as quoted in search results (the scanned book couldn't be read here) | Independent suspensions: h = 30 to 100 mm front, 60 to 130 mm rear | Road 30–100 / 60–130 mm (was 20–110 / 50–160) |
| Caster | Steering guides, via search excerpts (e.g. [MotoIQ, *Ultimate Handling Guide* part 8](https://motoiq.com/the-ultimate-handling-guide-part-8-understanding-your-caster-king-pin-inclination-and-scrub/2/); not read in full) | Street vehicles about 3–6° (2–8° in some) | Road 3–7°; autocross (adjustable plates, more caster) 4–8° |
| Camber, caster (drift) | Drift setup guides, via search excerpts ([MotoIQ, *Basic Drift Chassis Setup* part 3](https://motoiq.com/Basic-Drift-Chassis-Setup-Part-3), [Suspension Secrets](https://suspensionsecrets.co.uk/drift-car-set-up), [Scarles](https://scarles.co.nz/blogs/news/drift-car-alignment-what-do-toe-camber-and-caster-actually-do)) | Front camber −3 to −5° (−4 to −7° with little gain on lock); caster 5–12°, "as much as fits", ≈ 7° on most cars; rear camber about 0 (preferences vary); front toe 0 or some toe-out | Drift: front camber −5.5 to −2.5°, rear −1.5 to +0.5°, caster 6–12° |
| Static camber (autocross) | Club practice (SCCA *Beyond the Build*, ch. 1; owner forums): varies a lot by car and tire; street-tire cars less | — | Autocross −3.5 to −1° front, −2.5 to −0.5° rear (judgment within that practice) |
| Front roll-stiffness share | Rule of thumb from Milliken / OptimumG's "magic number" (front share of lateral load transfer ≈ static front weight % + 5 points), as reported on [Grassroots Motorsports](https://grassrootsmotorsports.com/forum/tech-tips/tire-lateral-load-transfer-distribution-tlltd/139846/page1) and [HP Academy](https://hpacademy.com/courses/suspension-tuning-and-optimization/lateral-load-transfer-basics-why-load-transfer-is-important) (which questions how much it matters); [OptimumG, *Magic Numbers*](https://optimumg.com/magic-numbers-2/) gives no typical value | For 45–55 % front weight: ~50–60 % | Circuit / formula 45–60 %, autocross 48–62 %. Road cars more (safe understeer): judgment |
| Anti-dive / anti-squat | Setup guides and calculators, via search excerpts ([Suspension Secrets](https://suspensionsecrets.co.uk/anti-squat-dive-and-lift-geometry/) and others) — they disagree | Passenger anti-dive 20–40 % (one) or 5–15 % (another); anti-squat 50–75 % (one calculator), fast cars 40–70 %; drag cars 100 % and more (to 130 %+) | Road anti-dive 5–40 %, anti-squat 15–75 %; drag 80–140 %; the rest judgment |
| Toe, camber gain, ride height | — | No usable typical values found. Formula Student camber-gain targets are given per degree of roll (≈ 0.6–0.8° / °), not per 100 mm of travel | Judgment |

**Couldn't be read here** (blocked, or scanned / image-only PDFs): Tire Rack's alignment pages, SCCA's *Beyond the Build*
article body, the Reimpell PDF, a University of Delaware FSAE report. The Reimpell and KTH values above come from
search-result excerpts, not from the documents themselves.

## Changes in round 6

- New kind **Autocross (road-based car)**. *Autocross / track* is now **Circuit / formula** (same key: edited ranges
  carry over).
- Road: KPI 10–15°, roll centers 30–100 / 60–130 mm, ride frequency 0.9–1.5 / 1.0–1.7 Hz, caster 3–7°, anti-dive
  5–40 %, anti-squat 15–75 %.
- Circuit / formula: ride frequency 2–4 Hz, KPI 0–8°, caster 3–8°, front roll center 0–50 mm, rear 0–80 mm, static
  camber −3 to −0.5° front, ride height from 25 mm, anti-squat 0–40 %, front roll share 45–60 %.
- Drift: front camber −5.5 to −2.5°, rear −1.5 to +0.5°, caster 6–12°, rear ride frequency to 3 Hz.
- Edited ranges: only your edits are kept in this browser now. Before, one edit saved the whole table and froze every
  default. A saved round-5 table is carried over with only the ranges that differ from round 5's defaults.

## Breaking (round 11, M4a and M4b)

Not a setup range, but the same question: where the pass rule **Part overloaded**'s defaults come from (a corner's
force at its tire as a multiple of its static load: breaks at 4.5×, warns at 3×).

| Value | Source | What it says | Used for |
|---|---|---|---|
| 3× vertical | The OEM "1-2-3" load cases, as described in an [Altair community post](https://community.altair.com/discussion/36442) (not a primary OEM document) | "Longitudinal force of 2G acting upon the tire contact patch to simulate a braking scenario. The vertical force of 3G acting upon the wheel patch to replicate an extreme bump scenario"; 1 G lateral for cornering | *Warn at* 3× |
| Safety factor ≈ 1.5 | Judgment, with one design report: a Lawrence Technological University Formula SAE paper (via [Scribd](https://es.scribd.com/document/181902410/fsae-design-suspension-components-pdf), not read in full) reports a minimum control-arm safety factor of 1.7 under combined braking (1.4 g) and cornering (1.3 g); a [NAU Formula SAE report](https://ceias.nau.edu/capstone/projects/ME/2025/F24toSp25_Formula25/documents/FSAE_SuspensionReport1.docx) sized its rocker for 2.5 g braking and a 2 g bump, "higher than our car will likely experience" | 3 × 1.5 = 4.5× | *Breaks at* 4.5× |

Both are estimates for a whole corner. Since M4b each part is rated against the same cases at the design position:
3 g up, 2 g braking with 1 g up, 1 g cornering (each way) with 1 g up — the 1 g up on the braking and cornering cases
is judgment (the corner's own weight on it while braking or cornering) — × the safety factor; the part furthest past
its own rating is named. The rule is a Warning by default for that reason, and its limits are editable.

## Driver injury (round 11, M4c)

Where the pass rule **Driver injury**'s model and limits come from: Somers, Gohmert and Brinkley, *Application of the
Brinkley Dynamic Response Criterion to Spacecraft Transient Dynamic Events*, NASA/TM-2013-217380-REV1 (2017),
[NTRS 20170005913](https://ntrs.nasa.gov/citations/20170005913): its Equations 2–4 and Tables 7–9. NASA's lunar
transient acceleration white paper ([NTRS 20205003915](https://ntrs.nasa.gov/citations/20205003915)) uses the same.

| Axis | Direction (the TM's) | ωn (rad/s) | ζ | Low (≈ 0.5 %) | Medium (≈ 5 %) | High (≈ 50 %) |
|---|---|---|---|---|---|---|
| x | eyeballs in: pushed back into the seat | 62.8 | 0.2 | 35 | 40 | 46 |
| x | eyeballs out: forward into the belts | 56.0 | 0.04 | −28 | −35 | −46 |
| y | eyeballs left or right: sideways | 58.0 | 0.07 | ±15 | ±20 | ±30 |
| z | eyeballs down: into the seat | 52.9 | 0.224 | 15.2 | 18.0 | 22.8 |
| z | eyeballs up: out of the seat | 47.1 | 0.24 | −13.4 | −16.5 | −20.4 |

Table 7's risks are approximate ("Because statistical uncertainty remains for many of the BDRC axes, the probability of
injury is provided as a relative scale"). The +z axis (the Dynamic Response Index) is the best validated: its risk
comes from operational USAF ejection seats' thoracolumbar spinal injuries. The other axes' limits rest on fewer, smaller
studies of young volunteers. The rule fails past the medium limits (about 5 % risk) and warns past the low ones (about
0.5 %); its two thresholds scale them.

One choice is made here, not in the TM: the seat's acceleration is its felt one (what an accelerometer on the seat
reads, its acceleration less gravity), so the driver at rest carries 1 g. The TM uses "the measured acceleration, per
axis, of the seat at the critical point". The seat's place is an input, at the CG by default.

## Drop height (round 11, M4d)

The drop height (Vehicle results → Body) adds no values of its own: each drop is judged by the Default pass rules,
so by the *Part overloaded* and *Driver injury* values above (4.5× per corner and per part, the 5 % limits). The
search's steps (from 10 cm, to 3 m at most, to 1 cm) are choices of resolution, not sourced values.
