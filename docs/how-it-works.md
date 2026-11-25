# How it works

This page walks through the whole backend, one small step at a time. It starts with a car driving down a street and ends with a number on a screen, and it names the file and the function that does each step, so that you can open it and read along.

You need to know a little Python. You do not need to know anything about cameras, neural networks, trackers, web servers or databases: each idea is explained the first time it is needed, and [the words](#3-the-words-you-need) are collected in one place.

All paths are inside `backend/trafficpi/` unless they begin with something else. The worked numbers were made by running the code they describe.

**Contents**

1. [The big picture](#1-the-big-picture)
2. [The whole story in twelve steps](#2-the-whole-story-in-twelve-steps)
3. [The words you need](#3-the-words-you-need)
4. [Where everything is](#4-where-everything-is)
5. [Starting the vision service](#5-starting-the-vision-service)
6. [The camera loop](#6-the-camera-loop)
7. [Getting a frame](#7-getting-a-frame)
8. [Finding the objects](#8-finding-the-objects)
9. [Ignoring what should be ignored](#9-ignoring-what-should-be-ignored)
10. [Following each vehicle](#10-following-each-vehicle)
11. [Turning the picture into metres](#11-turning-the-picture-into-metres)
12. [Counting](#12-counting)
13. [Judging a stop](#13-judging-a-stop)
14. [Saving what happened](#14-saving-what-happened)
15. [Trails](#15-trails)
16. [Evidence: the picture and the clip](#16-evidence-the-picture-and-the-clip)
17. [What a viewer sees](#17-what-a-viewer-sees)
18. [The helpers: drift, health, cleaning up, the watchdog](#18-the-helpers-drift-health-cleaning-up-the-watchdog)
19. [The database](#19-the-database)
20. [The profile and the settings](#20-the-profile-and-the-settings)
21. [The API service](#21-the-api-service)
22. [Logging in, step by step](#22-logging-in-step-by-step)
23. [What each part of the API does](#23-what-each-part-of-the-api-does)
24. [The daily email](#24-the-daily-email)
25. [Backups and the admin command](#25-backups-and-the-admin-command)
26. [Every thread, and what it may touch](#26-every-thread-and-what-it-may-touch)
27. [When something goes wrong](#27-when-something-goes-wrong)
28. [How the Pi runs it](#28-how-the-pi-runs-it)
29. [Trying it without a camera](#29-trying-it-without-a-camera)
30. [If you want to change something](#30-if-you-want-to-change-something)

---

## 1. The big picture

There are **two programs** and **one database file**.

```
   the street
       │ light
       ▼
 ┌───────────┐   30 pictures     ┌──────────────────────────────────────────────┐
 │  camera   │ ────────────────► │ trafficpi-vision            (program 1)      │
 └───────────┘    a second       │                                              │
 ┌───────────┐                   │  picture → objects → tracks → events         │
 │ Hailo chip│ ◄───────────────► │  (what is in it, who is who, what happened)  │
 └───────────┘   "what is here?" └───────┬──────────────────────────────┬───────┘
                                  events │                              │ what it sees now
                                         ▼                              │ (127.0.0.1:8001)
                                 ┌───────────────┐                      │
                                 │ trafficpi.db  │                      │
                                 │ (SQLite) and  │                      │
                                 │ evidence/     │                      │
                                 └───────▲───────┘                      │
                                         │ reads and settings           ▼
                                 ┌───────┴──────────────────────────────────────┐
                                 │ trafficpi-api               (program 2)      │
                                 │  login, numbers, pictures, the web page      │
                                 └───────────────────┬──────────────────────────┘
                                                     │ port 8000
                                                     ▼
                                              your web browser
```

**Why two programs?** The first must never stop counting. The second talks to the outside world, which is messy: slow browsers, wrong passwords, big questions. If the second one misbehaves or is restarted, the first does not notice. And only one program at a time can have the camera open, so one program owns it.

**How do they talk?** In two ways. The vision service writes what happened into the database, and the API reads it from there. For what is happening *right now* (the live picture, the boxes) the vision service has a tiny web server that only this machine can reach, and the API passes it on to people who are logged in.

## 2. The whole story in twelve steps

A car drives along the street and through a stop sign. This is everything that happens, thirty times a second. Each step has its own chapter below.

| # | What happens | Where |
|---|---|---|
| 1 | The camera takes a picture, 640 × 360 pixels, with the exact time it was taken | `vision/sources.py`, `PiCameraSource.read` |
| 2 | The picture is put on a square grey canvas, because the neural network wants a square | `core/letterbox.py`, `Letterbox.apply` |
| 3 | The Hailo chip looks at it and answers "a car here, 83% sure" | `vision/detector.py`, `HailoDetector.detect` |
| 4 | Anything in a place you told it to ignore is thrown away | `vision/zones.py`, `DetectionFilter` |
| 5 | The car is recognised as *the same car* as in the last picture: "this is car 17" | `vision/tracker.py`, `ByteTracker.update` |
| 6 | If the road was measured, car 17 gets a position in metres and a speed | `vision/speedmeter.py`, `SpeedMeter.update` |
| 7 | Car 17 crosses a counting line: that is an event | `vision/rules/counting.py`, `CountingRule` |
| 8 | Car 17 crosses the stop line: did it stop? That is another event | `vision/rules/stop_sign.py`, `StopSignRule` |
| 9 | The events go into the database | `db/store.py`, `record_count` and `record_stop` |
| 10 | If the car did not stop (or it cannot be told), a picture and a nine-second clip are written to disk | `vision/evidence.py`, `EvidenceRecorder` |
| 11 | The box around the car is shown to whoever is watching | `vision/service.py`, `LiveState`, then `vision/server.py` |
| 12 | When the car has gone, the path it took is saved | `vision/trails.py`, `TrailRecorder` |

Later, a browser asks "how many cars today?", and the API adds up the rows of step 9 (`api/stats.py`, `api/analytics.py`).

## 3. The words you need

| Word | What it means here |
|---|---|
| **frame** | One picture from the camera |
| **fraction of the frame** | How positions are written: 0 is the left (or top) edge and 1 is the right (or bottom) edge. The middle is (0.5, 0.5). It is the same whatever the picture's size |
| **y points down** | As on a screen: y = 0.9 is near the bottom. Worth remembering, it is the opposite of a graph in school |
| **box** | A rectangle around an object: `x0, y0, x1, y1`, its left, top, right and bottom |
| **ground point** | The middle of the box's bottom edge: where the wheels meet the road. Zones, lines and speeds all use this point |
| **detection** | "There is a car in this box, 83% sure", in one frame. It does not know about any other frame |
| **score** | The "83% sure", as 0.83 |
| **track** | One vehicle followed through many frames, with a number: "car 17" |
| **confirmed** | A track seen at least three times. Before that it may be a flicker |
| **rule** | A piece of code that looks at tracks and reports events. There are two: counting and stop signs |
| **event** | Something that happened once: a count, or a pass at a stop sign |
| **profile** | The document with your lines, zones, stop signs and road measurements |
| **pass** | One vehicle crossing a stop line the way the sign faces |
| **outcome** | What it did: `stopped`, `rolling`, `did_not_stop` or `indeterminate` |
| **sensor timestamp** | The camera's own clock reading for a frame, in nanoseconds. All timing uses this and not "when the program got round to it" |
| **monotonic clock** | A clock that only ever goes forward. Setting the time of day does not move it |
| **COCO class** | One of the 80 kinds of thing the network was trained on. Six matter here: person, bicycle, car, motorcycle, bus, truck (`core/coco.py`) |

## 4. Where everything is

```
backend/trafficpi/
├── core/        plain ideas with no hardware, no web and no database in them
│   ├── types.py            Detection
│   ├── geometry.py         Line and Polygon: which side? inside? crossing?
│   ├── letterbox.py        the picture on the square canvas
│   ├── ground.py           the road in metres
│   ├── speed.py            speeds in words and units
│   ├── clock.py            the camera's clock and the wall clock
│   ├── sun.py              sunrise and sunset
│   ├── stop_hours.py       when stop signs are judged
│   ├── profile.py          the shape of the profile document, and its checks
│   ├── *_settings.py       what can be set, and its limits
│   ├── paths.py            where files go
│   └── notify.py           talking to systemd, and the heartbeat
├── vision/      program 1
│   ├── cli.py              the command `trafficpi-vision`
│   ├── service.py          the camera loop, and LiveState
│   ├── sources.py          camera, video file
│   ├── detector.py         the Hailo chip
│   ├── zones.py  tracker.py  speedmeter.py  engine.py
│   ├── rules/              counting.py, stop_sign.py
│   ├── trails.py  evidence.py  drift.py  health.py  metrics.py
│   ├── server.py           the local web server (127.0.0.1:8001)
│   ├── profile.py          a profile document → the objects the engine uses
│   ├── demo.py             a made-up street
│   └── recorder.py  replay.py  compare.py  annotate.py  pipeline.py   tools
├── db/          the database
│   ├── models.py           the tables
│   ├── session.py          opening it, migrations
│   ├── store.py            every question and every write
│   └── mail_store.py       the daily email's tables
├── mail/        the daily email
└── api/         program 2
    ├── cli.py              the command `trafficpi-api`
    ├── app.py              all the addresses (routes)
    ├── front_door.py  auth.py  limits.py  static.py
    ├── stats.py  analytics.py  export.py  system_history.py  trail_views.py
    ├── schemas.py          the shape of every answer
    └── admin.py  backup.py the command `trafficpi-admin`
```

One rule keeps it tidy: **`core` knows nobody, and `api` knows them all.** (Between them it is less strict: `db` knows the events that `vision` makes, because it stores them, and `vision` knows the store.) The rules in `vision/rules/` know nothing of cameras or databases, so a recorded drive can be put through them in a test.

## 5. Starting the vision service

`trafficpi-vision run` goes through these steps (`vision/cli.py`):

1. **`entry()`** calls `main()`, and when that is done leaves with `os._exit`. The Hailo library crashes if Python shuts down the ordinary way, so it is not given the chance. Everything of ours has been saved by then.
2. **`main()`** reads the command line and makes a `StopRequest` (`vision/shutdown.py`). That object catches Ctrl-C and systemd's "please stop", and everything that loops asks it now and then whether to stop.
3. **`cmd_run()`** does the real work:
   1. It works out the **data directory**: `--data-dir`, else `$TRAFFICPI_DATA_DIR`, else `backend/data` (`core/paths.py`). A replay or the made-up street gets a folder of its own, so that pretend traffic never mixes with the real numbers.
   2. It **opens the database** (`open_store` in `db/store.py`): the folder is made private (only you can read it), the file is opened, the tables are brought up to date, and a row for the camera is made if there is none.
   3. It **loads the model onto the chip** (`_make_detector`). `find_hef` asks the chip what it is (Hailo-8 or Hailo-8L), and picks the model file made for it. If the good model is not there it takes the one that comes with the Hailo packages and says so in the log.
   4. It makes a **`VisionService`** with the camera, the detector and the database.
   5. It starts the **little web server** on a thread of its own (`ServerThread`).
   6. It tells systemd **`READY=1`** and starts the **heartbeat** (chapter 18).
   7. It calls **`service.run(stop)`**, which does not return until it is time to stop.
4. **`VisionService.run()`** reads everything it needs from the database (the profile, and the settings for trails, evidence, people and stop hours), starts the drift check, opens the camera, and enters the loop.

If the camera will not open, it does not give up. It says "camera offline" to whoever is watching, waits five seconds and tries again. After five minutes it raises `CameraUnavailable` and the program ends on purpose, because systemd will then start it afresh, and a fresh start also resets the camera library.

## 6. The camera loop

This is the heart: `VisionService._loop` in `vision/service.py`. Every frame goes through it, in this order:

```
1  beat()                       "I am alive" (chapter 18)
2  _tick()                      every 5 s: temperature, load, frame rate
3  reload asked for?            → read the profile and the settings again
4  frame = source.read()        wait for the next picture
5  drift.offer(frame)           once a minute: has the camera moved?
6  detector.detect(frame)       what is in it?
7  people switched off?         → drop the people
8  engine.update(...)           zones → tracker → speeds → rules
9  store each event             (skipping stops outside the stop-sign hours)
10 trails                       note where each vehicle is
11 evidence                     keep the last 12 seconds, if there is a sign
12 live.publish_frame(...)      for the viewers
13 events waiting? clean-up due?
```

Three promises shape this code:

- **It must keep up.** The camera gives a frame every 33 milliseconds. Finding the objects takes about 27 of them, nearly all spent waiting for the chip. So nothing slow may happen in the loop. Writing clips, checking for drift, deleting old files and talking to browsers each have a thread of their own. Even judging a stop was rewritten because it once took a whole second after a two-minute wait.
- **It must survive.** Everything that touches the disk, the database, the settings or the evidence is wrapped so that a failure is logged and the loop goes on. (A fault in the detector or the tracker themselves ends the program, and systemd starts it again.) A database that is locked, a settings value that makes no sense, a disk that is full: none of them stops the counting. (A write on the loop waits at most a quarter of a second for another program's, and is then kept for later.)
- **It must be honest about time.** If a frame is missed, the next one simply carries a later timestamp, and the maths uses that. Nothing assumes "a thirtieth of a second has passed".

If the camera fails (`source.read()` raises, or nothing comes for five seconds), the loop reports it, closes the camera, waits five seconds and opens it again. Closing has a time limit of its own, ten seconds, because the camera library has been seen to hang there for ever.

## 7. Getting a frame

`vision/sources.py` has three places a frame can come from, and the loop cannot tell them apart: they all have `start`, `read` and `stop`.

- **`PiCameraSource`**, the real camera. The Pi's camera chip makes two pictures at once: a big one (1280 × 720) for still pictures and recordings, and a small one (640 × 360) for the detector. The small one costs the processor nothing, because the camera's own hardware makes it. Three settings matter:
  - *the sensor mode* is chosen so that the whole view is used, not a crop of the middle;
  - *the focus is fixed* far away, because a lens that hunts for focus blurs the cars;
  - *the exposure prefers short times*, for the same reason.

  `queue=True` keeps the newest finished frame for the next read, and only that one, so frames never pile up. Without it, a loop that takes 34 milliseconds instead of 33 would miss every second frame: the one that was ready a moment too early is thrown away, and the read waits for the next. On a hot board that was the difference between 20 frames a second and 30.
- **`VideoFileSource`**, a recorded video, as fast as it can be read.
- **`RealtimeLoopSource`**, a recorded video played at its own speed, over and over, so that a recording can stand in for the camera.

A `Frame` is the picture (an array of numbers: height × width × 3 colours), a running number and **`timestamp_ns`**, the camera's own time for it.

**From camera time to the time of day.** The camera's clock counts from when the Pi started. `WallClock` in `core/clock.py` measures how far that is from the real time, once a minute, and adds the difference. Speeds and durations always use the camera's clock. Only what is stored or shown to people uses the time of day.

## 8. Finding the objects

### 8.1 Making it square

The network was trained on square pictures of 640 × 640. Our picture is 640 × 360. Squashing it would make every car look wrong, so it is put in the middle of a grey square instead, with grey bars above and below. That is called **letterboxing** (`core/letterbox.py`).

For our sizes: the picture keeps its 640 × 360, and there are 140 rows of grey above it and 140 below. When the network says "a car from 0.40 to 0.60 of the *square's* height", that has to be turned back into the picture:

```
0.40 of 640 = row 256 of the square;  256 - 140 grey rows = row 116 of the picture;  116 / 360 = 0.322
```

That is `box_to_source`. Boxes that end up wholly in the grey are dropped.

### 8.2 Asking the chip

`HailoDetector.detect` in `vision/detector.py` does three things and times each:

1. **preprocess**: the picture onto the canvas (about 0.2 ms);
2. **infer**: the canvas to the chip and the answer back (about 27 ms, spent waiting);
3. **postprocess**: the answer into `Detection` objects (a few hundredths of a millisecond).

The answer is a list for each of the 80 classes, and in it rows of `[top, left, bottom, right, score]`. `parse_nms_output` keeps the six classes that matter and the rows that score at least a threshold.

**Why a low threshold?** The service keeps detections down to 0.25, far less than "sure". A car half hidden behind a pole may only score 0.3, and the tracker can use that to keep hold of a car it already knows. It never *starts* a track from one (chapter 10).

### 8.3 Two things that are done on purpose

- **The detector is never closed.** On this Pi, closing the Hailo library makes one of its own threads crash within a second. So `close()` just keeps the objects alive until the program ends. Changing the model means restarting the program.
- **The canvas is in the ordinary order** (each pixel's red, green, blue together), although the chip would rather have whole rows of red, then green, then blue. In the chip's order the library hands our memory to the driver for every single frame, and the driver up to version 4.23 makes the kernel write a 36-line complaint each time: thirty a second, 34 gigabytes in a day. In the ordinary order the library copies the canvas into memory it registered once. `SAFE_MAP_DRIVER` switches to the faster way by itself once the driver is new enough.

## 9. Ignoring what should be ignored

`DetectionFilter` in `vision/zones.py` is the simplest step. For each detection it takes the ground point and asks:

- Are there **detection zones**, and is the point in none of them? Drop it.
- Is the point in any **exclusion zone**? Drop it.

"Is a point inside an outline?" is `Polygon.contains` in `core/geometry.py`. The trick is an old one: walk from the point straight to the right and count how many edges you cross. An odd number means you started inside.

It happens *before* the tracker, so a parked car in an exclusion zone costs nothing and shows up nowhere.

## 10. Following each vehicle

A detection says "there is a car here". Thirty times a second, for every car. To count cars you need to know that they are all *the same* car. That is the **tracker** (`vision/tracker.py`). It is a well-known method called ByteTrack, and it takes four ideas.

### Idea 1: guess where each one will be

For every known vehicle the tracker keeps where it is and how fast it moves, and from that predicts where it should be now. The tool is a **Kalman filter** (`KalmanBoxFilter`): it blends its own prediction with what the detector says, and trusts each according to how sure it is.

A car moving 0.01 of the picture to the right in every frame, from a standing start:

| Frame | Predicted left edge | Detector says | Kept | Speed it has learnt |
|---|---|---|---|---|
| 1 | 0.1000 | 0.1100 | 0.1087 | 0.0021 a frame |
| 2 | 0.1107 | 0.1200 | 0.1180 | 0.0050 |
| 3 | 0.1230 | 0.1300 | 0.1283 | 0.0069 |
| 4 | 0.1353 | 0.1400 | 0.1388 | 0.0079 |
| 5 | 0.1466 | 0.1500 | 0.1490 | 0.0084 |

It did not know the car was moving, and after five frames it has nearly learnt the true 0.01. If the detector misses the car for a few frames, the prediction carries on.

### Idea 2: measure how well two boxes agree

**Intersection over union** (IoU, `iou_matrix`): the area two boxes share, divided by the area they cover together. 1 means the same box, 0 means they do not touch. The boxes `(0.10, 0.50, 0.20, 0.60)` and `(0.12, 0.50, 0.22, 0.60)` share 0.67.

### Idea 3: match them up, sure ones first

Every frame (`ByteTracker.update`):

1. Predict every track forward to now.
2. Throw out duplicates: if a box overlaps a better one by more than 0.7, it is the same vehicle seen twice (say, as a car *and* as a truck).
3. Split the detections into **sure** (score at least 0.45 with the usual model) and **weak** (0.25 to that; the tracker itself would take them down to 0.1).
4. **Pass 1:** match the sure ones to all the tracks, choosing the pairing with the best total overlap (`linear_sum_assignment`, the "Hungarian" method). An overlap under 0.2 is no match.
5. **Pass 2:** match the weak ones to the tracks that are left *and were seen in the frame before*. An overlap under 0.4 is no match. This is the "Byte" idea: a weak detection is not good enough to start a track, but it is good enough to keep one.
6. A track that matched is updated. One that did not is **lost**, and dropped after one second without a match (a track that was never confirmed is dropped at once).
7. A sure detection that nobody claimed starts a new track with a new number.

### Idea 4: do not trust a first sight

A new track is *tentative* and becomes **confirmed** after three matches. Counting, stop signs and trails ignore what is not confirmed.

The *kind* of vehicle is a vote: each detection adds its score to its class, and the class with the most points is what the track is called. One frame that says "truck" does not turn a car into one.

## 11. Turning the picture into metres

Far away, a car crosses few pixels. Near the camera, many. To say how fast it really goes, the picture has to be put in metres. That is optional: without it everything else works, and speeds are only rough estimates from the size of the box.

### 11.1 The map (`core/ground.py`)

You draw a rectangle on the road and say how wide and long it really is. In the picture it looks like a slanted four-sided shape, because of perspective. There is exactly one way to "unbend" a flat plane so that those four corners become a true rectangle. It is called a **homography**, and it is nine numbers in a 3 × 3 grid. Put any point of the road through it and out come metres. `GroundMap.to_ground` does that. A point above the horizon is not on the road at all, and the answer is `None`.

### 11.2 How far it can be believed

Corners drawn by hand are a few pixels off. `estimate_accuracy` takes that seriously: it shakes the corners by what a careful person gets wrong (3 pixels, and 2% on the lengths), 200 times, and looks at how much the metres change, for each part of the picture. The places where they change by more than 10% are not trusted, and no speed is given there.

### 11.3 The speed (`vision/speedmeter.py`)

For each track the meter keeps the last second of positions in metres, and fits a straight line through them. The slope of that line is the speed. A fit is steadier than "distance between two points", because the box shakes a little in every frame and a fit averages that out.

A speed is given only if it can be believed. Otherwise it is `None`, which means **not measured** and never zero. It is `None` when:

- fewer than 5 points, or less than 0.6 seconds of them;
- there was a gap of more than 0.4 seconds;
- a point lies more than a metre off the line (the track jumped to another car);
- the box touches the left, right or bottom edge of the picture (it is cut off);
- the place is not trusted (11.2), or the answer is over 45 m/s, about 100 mph.

## 12. Counting

A counting line has two ends, `a` and `b`. Stand at `a` and look towards `b`: everything is on your left or on your right. `Line.signed_distance` gives a negative number on the left and a positive one on the right. For the line from (0.2, 0.5) to (0.8, 0.5):

```
a point just above it, (0.5, 0.45)  →  -0.05   left
a point just below it, (0.5, 0.55)  →  +0.05   right
```

Going from left to right counts as **+1** (forward), the other way as **-1** (reverse).

That sounds easy. The hard part is *not* counting things that did not happen. Boxes shake. A car standing right on the line would flip sides again and again. `CountingRule._observe` (`vision/rules/counting.py`) prevents that in five ways:

1. **A dead band.** Closer to the line than a margin (a fifth of the box's height) the car is on neither side.
2. **Patience.** The new side has to be seen in two frames in a row.
3. **The segment, not the endless line.** The move from the last sure point on the old side to the first on the new side has to pass *between* `a` and `b` (with 2% of slack at the ends).
4. **Confirmed tracks of the right kind only**, if the line has kinds.
5. **Once each way.** A track counts at most once per line and direction.

The result is a `CountEvent`: the time, the track's number, its kind, the line, the direction, and the speed if there is one.

## 13. Judging a stop

A stop sign in the profile is two drawings: an **approach zone** (the stretch of road where a stop counts) and a **stop line** that ends it. `StopSignRule` in `vision/rules/stop_sign.py` works like this.

### 13.1 Watch

While a confirmed track of the right kind has its ground point in the approach zone, a **sample** is noted about 15 times a second: the time, where it is, and *how big the vehicle looks*.

The size is the clever part. "Still" must mean the same near the camera and far from it, so distances are measured **in the vehicle's own sizes**. A car that looks 100 pixels big and moves 8 pixels has moved 0.08 of its size, and so has one that looks 20 pixels big and moves 1.6.

### 13.2 Decide, when it crosses the line

The crossing itself is found by the same code as a counting line. A crossing the wrong way is a car that came *out* of the side road, and is not judged. Then `_judge` looks at the samples:

| Question | Function | Default |
|---|---|---|
| What is the longest time it was still? | `longest_still` | still means that the box around all its points is at most 0.16 of its size across (a radius of 0.08) |
| What was the slowest it went, over any half second? | `slowest` | in its own sizes per second |
| What was the fastest, over any half second that can be trusted? | `fastest` | not used to judge, only shown |

and answers:

```
was it still for at least 1.0 s?                     → stopped
else: watched for under 0.8 s, or never measurable?  → indeterminate   ("unclear")
else: did it get slower than 0.7 sizes a second?     → rolling
else                                                 → did_not_stop
```

`1.0`, `0.08`, `0.8` and `0.7` can be changed for each sign in the editor.

**`longest_still`, a little closer.** It looks for the longest run of samples that all stay within a small space. Trying every start and every end would take a second for a car that waited two minutes, in the middle of the camera loop. But a run that starts later can only reach *as far or further*, so both ends only ever move forward. Four little queues remember the leftmost, rightmost, topmost and bottommost point of the run as it slides along. Each sample goes in once and comes out once, and the second becomes 7 milliseconds.

### 13.3 Only at certain hours

You can limit judging to daylight or to set hours (`core/stop_hours.py`). Daylight needs no internet: `core/sun.py` works out sunrise and sunset from the camera's place and the date. A pass outside the hours is **not judged at all**: no row, no picture. The cars are still counted. If a limit cannot be worked out (a value is damaged, say), passes are judged. A mistake here must cost nothing.

## 14. Saving what happened

`VisionService._record` puts the event in a queue, and `_write_events` empties the queue into the database, oldest first.

- **A count** (`Store.record_count`) does two things in one transaction: it adds a row to `events`, and it adds one to a running total in `minute_counts` for that minute, line, direction and kind. The totals are why a chart of a whole month is quick: nobody has to look at each car again.
- **A stop** (`Store.record_stop`) adds a row to `events` with the outcome and the numbers behind it as JSON.

If the database does not answer, the event stays in the queue and is tried again five seconds later, and once more when the service stops. If the database refuses one event again and again for some other reason, that one is given up after five tries, with an error in the log, so that it cannot hold up all the others.

## 15. Trails

For every vehicle that moves, the path it took is kept (`vision/trails.py`). Five times a second the ground point of each confirmed track is noted. When the track ends:

- fewer than 3 points, or a path that spreads over less than 5% of the picture? It went nowhere (a parked car), and is thrown away;
- otherwise it is packed small. Each position becomes a whole number from 0 to 65535, only the *changes* from point to point are kept, and the result is compressed. A path of five points is 29 bytes.

Paths are kept for a year unless you say otherwise. People's paths are not kept unless you switch that on.

## 16. Evidence: the picture and the clip

When a vehicle rolls through or does not stop, or it cannot be told, you want to see it. But by the time you know, the interesting seconds are over. So the last twelve seconds are always in memory (`vision/evidence.py`):

1. The loop **feeds** every other frame to the `EvidenceRecorder`. That only puts it in a small queue. While no stop sign is set up, or stops are not being judged, nothing is fed.
2. The **`evidence` thread** squeezes each frame into a JPEG of some 20 to 40 kilobytes and puts it in the `FrameRing`, which forgets what is older than twelve seconds.
3. When a pass needs a look, the loop makes an `EvidenceJob` (chapter 13's event, plus a caption) and hands it over.
4. The `evidence` thread waits until three seconds *after* the crossing are in the ring, then hands the job and its frames to the **`evidence-writer` thread**.
5. The writer makes a **picture** of the moment, with the car boxed and the sign drawn, and a **clip** from 6 seconds before to 3 after. The clip is made by `ffmpeg`, a program of its own, at a lower priority than the camera loop.
6. The loop picks up the names of the finished files, and `Store.attach_evidence` writes them into the event's row.

There are two threads because a clip takes most of a second. On one thread, three cars in a row would leave frames waiting longer than the queue has room for, and the clips would have holes.

The files are `evidence/<day>/stop-<event number>.jpg` and `.mp4`. The pictures are 640 by 360 pixels, too small to read a number plate or a face, and that is on purpose.

**How it is kept small.** Every ten minutes `clean_up` deletes clips older than their outcome allows (3 hours for a roll, 48 for a pass that did not stop), then everything older than 30 days, then the oldest until it all fits in 2 GB *and* a gigabyte of disk is free. All of those but the last are settings.

## 17. What a viewer sees

The loop must not wait for a browser, so it never talks to one. It writes into **`LiveState`** (`vision/service.py`): the newest picture, the boxes, the frame rate, the last thirty events. One lock guards it and is held only to copy a few things.

A little web server on another thread (`vision/server.py`) reads from it:

| Address | What it gives |
|---|---|
| `GET /health` | one line of facts, for scripts and `check_boot.sh` |
| `GET /state` | everything in `LiveState` but the picture |
| `GET /snapshot.jpg` | a full-size still |
| `GET /preview.mjpg` | the moving picture: one JPEG after another in an answer that never ends, ten a second |
| `WS /live` | the state, ten times a second, over a WebSocket |
| `POST /reload` | "read the profile and the settings again" |

It listens on `127.0.0.1`, which only programs on the Pi can reach, and refuses what a web page in a browser on the Pi could read: anything with an `Origin`, or for another name (`NoWebPages`). A page could still *show* the picture, as an image it cannot read. A frame is compressed once however many people watch (`PreviewEncoder`).

## 18. The helpers: drift, health, cleaning up, the watchdog

**Has the camera moved?** (`vision/drift.py`) Lines are drawn on a picture. If the camera is knocked, they are in the wrong place and every number is quietly wrong. So once a minute a frame is compared with the reference picture. The method finds up to 1,500 *features* (corners, mostly) in both, pairs them up, and works out the one shift, turn and zoom that most of the pairs agree on. Cars and leaves do not agree with the houses, and are outvoted. A move of 1% of the width, seen three times in a row, is a warning. At night it often cannot tell, and then it says nothing new.

**How is the machine?** (`vision/health.py`, `vision/metrics.py`) Every five seconds `_tick` reads the temperature, the load, the frame rate and whether the Pi is slowing itself down, and once a minute a row of that goes into the database. A minute with no row means the service was not running, which is information too.

**Cleaning up** (`_clean_up_if_due`): old trails and health rows every six hours, evidence every ten minutes, on a thread of their own. Deleting happens in small pieces so that the database is never busy for long.

**The watchdog** (`core/notify.py`). Programs do not only crash, they also *hang*: some call never returns, and nothing is logged. So the loop calls `beat()` on every pass. A separate thread, the `Heartbeat`, looks at when that last happened. If it was within 30 seconds, it tells systemd `WATCHDOG=1`. If not, it keeps quiet and writes into the log exactly where the loop is stuck. When systemd has heard nothing for 60 seconds, it kills the program and starts it again.

## 19. The database

It is one SQLite file, `trafficpi.db`. The tables (`db/models.py`):

| Table | A row is | Written by |
|---|---|---|
| `cameras` | a camera (there is one, `default`) | whoever starts first |
| `events` | a count or a stop, with its details as JSON, its evidence and what a person made of it | vision (a review: the API) |
| `minute_counts` | how many of one kind crossed one line in one direction in one minute | vision |
| `trails` | the path of one vehicle | vision |
| `health_samples` | how the machine was in one minute | vision |
| `profiles` | the profile document and its version | the API |
| `settings` | one setting: a key and a value | the API |
| `users` | the login (one) | `trafficpi-admin` |
| `mail_recipients`, `mail_sends`, `mail_deliveries` | the daily email | the API |

**Times** are always UTC: milliseconds since 1970 for events, whole seconds for minutes. The camera's time zone is only used when something is shown.

**Two programs, one file.** SQLite's WAL mode ("write-ahead log") lets one write while others read. A writer that finds another writing waits: the API up to five seconds, the camera loop a quarter of one (`busy_timeout`).

**Migrations.** When a new version needs another table, a small script in `db/migrations/versions/` adds it. Both programs check at start, and take turns with a lock file so that they do not both try.

**Every question is in `db/store.py`**, so there is one place to look when one is slow. Three habits there:

- Each call is one short transaction.
- Questions that return tens of thousands of rows ask for plain columns and put them into tuples, because building an object for each is several times slower.
- The order asked for is the order an index is already in: by time, and then by id (`_newest_first`, `events_after`). Asked for in any other order, SQLite sorts every event there has ever been to find the newest ten.

## 20. The profile and the settings

**The profile** is one JSON document: lines, zones, stop signs, the road's calibration. `core/profile.py` describes it with *pydantic* models, which check it: points inside the picture, outlines that do not cross themselves, ids that are unique, a rectangle that could really be one on a road. The dashboard's TypeScript types are generated from the same models, so the two cannot disagree.

`vision/profile.py` then **compiles** it into the objects the engine uses: `CountingLine`, `StopSign`, `DetectionFilter`, `GroundCalibration`.

**What happens when you press Save in the editor:**

1. The browser sends the document to `PUT /api/profile`.
2. The API checks it. Something wrong? A sentence that says what, and nothing is saved.
3. It is stored with the next version number.
4. The API calls `POST /reload` on the vision service.
5. The vision service sets a flag. Before its next frame the loop sees the flag, reads the profile and applies it.
6. If the profile is the one it already has (you only changed a setting), the rules are left alone, so that they do not forget the cars in view.

No restart. When the road has been measured anew, how far the new map can be believed takes over a second to work out; a thread does that first, and the loop finds it ready. If a stored profile turns out to be unusable, the one already running stays and the live page says why.

**Settings** (`trails_enabled`, `units`, `evidence_max_mb`, ...) are rows in `settings`. They are read leniently: a value that makes no sense is ignored and the default is used. The settings page saves all of them in one transaction.

## 21. The API service

`trafficpi-api` (`api/cli.py`) builds the application (`create_app` in `api/app.py`) and serves it with *uvicorn*, a web server for Python, using *FastAPI*, which turns a Python function into a web address.

### One request, from start to end

1. **The front door** (`api/front_door.py`). Two checks before anything else. Is the *name* the browser asked for one of this Pi's? A web page elsewhere can trick a browser into calling the Pi by the page's own name (*DNS rebinding*), and gets a 421. And does the request arrive whole, with headers of a sensible size, within 20 seconds? If not, the connection is closed.
2. **The size check** (`api/limits.py`). More than 16 KB (1 MB for a profile)? Refused with 413, *before* it is read into memory.
3. **The origin check** (`protect` in `app.py`). A request that changes something and says it comes from another website is refused with 403.
4. **The route.** FastAPI finds the function for the address and checks the parameters. A number that is too large or a date that is no date gives a 422 with one readable sentence.
5. **The login check** (`require_user`). Every route but four asks for it, with a parameter `user: User` or for a whole group at once, and answers 401 without a valid session. The live socket checks for itself.
6. **The work**, usually a question to `Store`. Functions written with plain `def` run on a worker thread. Those written with `async def` run on the *event loop*, which serves everybody, so anything in them that could wait (the database, the disk) is handed to a worker with `run_in_threadpool`.
7. **The headers.** Every answer gets the security headers: which scripts may run, no framing by other sites, no guessing of file types. The answers of the API are not kept by the browser, except the pictures and clips of passes, which never change once they are written: those it may keep, but it asks each time whether it may still show them.

The four that need no login: `/api/health`, `/api/auth/state` ("has a password been set?"), `/api/auth/login` and `/api/auth/logout`.

### The dashboard's files

The web page itself is files in `dashboard/out`, served by `api/static.py`. Three things happen to them on the way:

- **Each page gets its own security policy.** The page contains a few scripts written straight into it. The policy lists a fingerprint of each, and the browser runs those and no others, so a script that somebody managed to sneak in would not run.
- **Text is compressed**, once for each version of a file, and is then a third of the size.
- **Files named by their contents are kept for good** by the browser, and pages are asked about each time, so a new build shows up at the next visit.

## 22. Logging in, step by step

1. `trafficpi-admin set-password` stores a **hash** of your password, never the password. The hash is *Argon2id*, made to be slow (0.15 s) and to need 64 MB, so that guessing is expensive.
2. You type your name and password. The browser posts them to `/api/auth/login`.
3. **Too many wrong tries?** `LoginThrottle` remembers failures by address and by name. Eight in ten minutes, and the answer is 429. A browser that has logged in before is counted on its own: it keeps a second cookie (`trafficpi_device`) that opens nothing but says "I have been here". Otherwise a stranger could lock you out just by guessing badly.
4. **A free slot?** At most two passwords are checked at once (`HashingSlots`), so that a flood of logins cannot eat the memory the camera needs. The third gets a 503 at once.
5. The password is checked. If there is no such user, a made-up hash is checked instead, so that the answer takes equally long and nobody can find out which names exist.
6. If it is right, you get a **cookie**: your name and a 16-character *stamp* of your password's hash, signed with the secret in `secret.key`. Nobody without that file can make or change one. It lasts seven days. JavaScript cannot read it (`HttpOnly`), and other sites cannot make your browser send it (`SameSite=Strict`).
7. With every later request the signature is checked, and the stamp is compared with that of your *present* password hash. **Set a new password and every old cookie is dead**, on every device. A live view that is open at the time is ended within 15 seconds.

There is no list of sessions on the server. The cookie itself is the session.

## 23. What each part of the API does

| Addresses | File | What it does |
|---|---|---|
| `/api/stats/today`, `/api/stats/series` | `api/stats.py` | adds up `minute_counts` by hour, kind and line |
| `/api/stats/stops`, `/traffic`, `/speeds` | `api/analytics.py` | the Data page: shares, busiest hours, percentiles, over *local* days |
| `/api/export/*.csv` | `api/export.py` | every event as a spreadsheet, however far back, a page of 2,000 at a time, so that it never has to fit in memory. (The sums of the Data page stop at a year.) A cell that a spreadsheet would take for a formula gets an apostrophe |
| `/api/events` | `app.py` | the newest events |
| `/api/stops...` | `app.py` | passes to review, saying "false alarm", and their pictures and clips |
| `/api/trails...` | `api/trail_views.py` | a day by the hour, and the paths themselves (an even sample, 5,000 of them unless more are asked for, with the true total) |
| `/api/profile...` | `app.py` | the profile and its reference picture. Saving says which version the page started from (`base_version`), and gets a 409 if another page has saved since |
| `/api/calibration/report` | `api/calibration_routes.py` | how good a road rectangle is, as you draw it |
| `/api/stops/hours` | `api/stop_hours_routes.py` | when stops are judged |
| `/api/auth/me` | `app.py` | who is logged in, and whether this viewer may have the live video |
| `/api/settings` | `app.py` | the settings page |
| `/api/status`, `/api/system/history` | `api/machine.py`, `api/system_history.py` | the System page: how the Pi is, and how it has been |
| `/api/mail...` | `api/mail_routes.py` | the daily email |
| `/api/snapshot.jpg`, `/api/preview.mjpg`, `WS /api/live` | `app.py`, `api/vision_client.py` | passed on from the vision service |

**Local days.** "Today" means today where the camera is. A day is from local midnight to local midnight, so it has 23 or 25 hours when the clocks change. To turn a hundred thousand times into local hours quickly, `_LocalTimes` works out each quarter of an hour once: every time zone on Earth is a whole number of quarters from UTC.

**A picture is only served if it really is in the evidence folder.** The path comes from the database, and even so `_evidence_file` works out where it truly points and refuses anything outside.

**Passing on the live view.** The API opens its own connection to the vision service for each viewer and copies what comes. When the vision service is away, the socket says `{"type": "offline"}` and tries again every second. Every 15 seconds it checks that the viewer's login still holds. At most twelve can watch the moving picture at once.

## 24. The daily email

It is off until you switch it on. The code is in `mail/`:

| File | What it does |
|---|---|
| `settings.py` | checks addresses, names and the key; keeps the key in a file of its own, never in the database |
| `schedule.py` | *when*: the moments a schedule names, right even on days when the clocks change |
| `digest.py` | *what*: turns the numbers into words, as text and as HTML |
| `mailer.py` | *how*: one HTTPS request to Resend, or (for tests) a file in `outbox/` |
| `service.py` | puts them together |
| `scheduler.py` | a thread that calls `tick()` every 30 seconds |

Each **`tick`** does the same five things (`MailService._tick`):

1. Give back copies that a crashed program had taken and never finished.
2. Switched off? Cancel what is waiting, and stop here.
3. Has a scheduled moment passed that has not been dealt with? Make the mail and one *copy* for each recipient. More than six hours late (the Pi was off)? Note it as skipped instead.
4. Send the copies that are due, one by one. A copy is **claimed** first: its status is changed from `pending` to `sending` in a way that works for one taker only.
5. Tidy up.

**Why nobody gets it twice.** The claim, and a key that is the same for the same copy (`trafficpi-<moment>-<recipient>`), which Resend uses to recognise a repeat. A crash between "sent" and "noted as sent" then leads to a second request and not to a second mail.

**When it fails.** "Try later" answers (no network, too many requests, a fault at their end) are retried after 1, 5 and 15 minutes and then every 15, until six hours have passed. A refusal is final, and the reason is shown next to the recipient.

## 25. Backups and the admin command

`trafficpi-admin` (`api/admin.py`) has `set-password`, `users`, `backup`, `restore`, `set-mail-key`, `digest`, `calibration-report` and `speed-check`.

**`backup`** (`api/backup.py`) copies the database while it is in use. SQLite has a way to do that which gives one consistent moment. The copy, the session key, the mail key and the reference picture go into a `.tar.gz` that only you can read, first under a temporary name, so that a half-written one is never mistaken for a backup.

**`restore`** refuses while any program has the database open: it looks for open files, and for SQLite's locks, which show even when the program is sandboxed. It checks every name in the archive before unpacking anything (no path may lead outside), opens the database to see that it is sound and of a version it knows, and only then moves the old files aside (it does not delete them) and the new ones in. If that fails halfway, it puts the old ones back.

## 26. Every thread, and what it may touch

**The vision service**

| Thread | What it does | How it is kept apart from the loop |
|---|---|---|
| main | the camera loop | |
| `vision-server` and its workers | the local web server; a reload is asked for here | reads `LiveState`, under its lock; sets a flag for the loop; takes stills from the camera |
| `evidence` | takes frames in | a queue of at most 30 frames |
| `evidence-writer` | pictures and clips | a queue of jobs; a lock for the results |
| `drift` | has the camera moved? | one frame at a time, handed over under a lock |
| `clean-up` | deletes what is old; only while it is needed | its own database connection |
| `watchdog-heartbeat` | tells systemd we live | reads one number, and `LiveState` for the status line |
| `calibration` | works out a new road map; only while it is needed | the loop picks the answer up when it reloads |
| `camera-stop` | stops the camera, with a time limit; only while it is needed | |
| `throttle-flags` | asks `vcgencmd` whether the Pi is slowing itself down, every 5 s | one number |
| `evidence-closing` | lets a recorder that was switched off finish; only while it is needed | the recorder's own lock |
| a timer for each clip | stops an `ffmpeg` that takes over a minute | |
| `end-streams` | ends the viewers' streams when a stop is asked for | |
| native threads | the camera's and the chip's own libraries | |

**The API service**

| Thread | What it does |
|---|---|
| main | the event loop: every connection, every `async` function |
| worker threads (at most 40) | every plain `def` route, and whatever is handed over with `run_in_threadpool` |
| `mail-scheduler` | the daily email |

## 27. When something goes wrong

| What | What the code does |
|---|---|
| The camera gives no frame for 5 s | reports it, closes the camera, opens it again every 5 s; ends the program after 5 minutes so that systemd starts it afresh |
| The camera hangs while being closed | gives up after 10 s and ends the program |
| The loop hangs anywhere | the heartbeat stops, the log says where it is stuck, systemd restarts it within a minute and a half (30 s until it counts as stuck, and then 60) |
| The whole Pi hangs | its hardware watchdog resets it |
| The database is busy or away | a write gives up after a quarter of a second; events, trails, health and the names of evidence wait in bounded queues and are tried again every 5 s |
| One event cannot be stored at all | it is given up after five tries, with an error; `/health` counts it in `events_lost`, and so are events that no longer fit in the queue |
| A profile cannot be used | the one in use stays, and the live page says why |
| A setting makes no sense | the default is used |
| The disk is nearly full | no evidence is written and the oldest is deleted, so that the database always has room |
| `ffmpeg` is missing | pictures, no clips, and one warning |
| The vision service is down | the API still serves everything else and shows "offline" |
| The API is down | counting goes on |
| Power is cut | SQLite's log is replayed at the next start; at worst the last moments are missing |

## 28. How the Pi runs it

The files in `deploy/systemd/` are templates, and `scripts/install_services.sh` fills them in.

- **`trafficpi-vision.service`** and **`trafficpi-api.service`** start at boot, run as an ordinary user, and are started again if they end or go quiet. Both are *sandboxed*: they may read the system but not your home folder (only this checkout and its data), and write only to the data directory. The camera service gets three times the usual share of the processor when there is not enough, and is the last thing the kernel would stop if memory ran out.
- **`trafficpi-backup.timer`** makes a backup every night and keeps the newest few.
- **`trafficpi-reboot.timer`** restarts the Pi at a quiet hour, if you asked for that.
- **`trafficpi-link-watch.timer`** looks once a minute whether the Wi-Fi is still there, and brings it back in steps if it is not.

Everything the programs say goes to the journal: `journalctl -u trafficpi-vision -u trafficpi-api -f`.

## 29. Trying it without a camera

- **A made-up street.** `trafficpi-vision run --demo` (`vision/demo.py`) draws a road with cars on it. `DemoStreet` is the camera *and* the detector: it knows where its cars are. Everything after that, the tracker, the rules, the database, is the real thing.
- **A recording.** `trafficpi-vision record` keeps a clip and a **detection log**: for every frame, what the detector saw, one line of JSON each (`vision/recorder.py`). `trafficpi-vision replay` puts a log through the tracker and the rules. It needs no camera and no chip, and gives the same answer every time, which is why the tests do it too.
- **Comparing models.** `redetect` runs a model over a clip and writes another log. `compare` says where two logs differ. `annotate` draws what was seen onto the video.

## 30. If you want to change something

| You want to | Start here | And do not forget |
|---|---|---|
| change what counts as a stop | `vision/rules/stop_sign.py`, `_judge` | `tests/test_stop_sign.py` has drives to test with |
| add a rule | a class with `update` and `forget` like `CountingRule`; add it in `VisionService._apply` | an event class with the details; `_loop` passes on only `CountEvent` and `StopEvent`, so name yours there and in `_write_events`; a method of `Store` that keeps it; a line in `EventOut` and the page that shows it |
| add something to draw in the editor | `core/profile.py` | raise `schema_version`, then `scripts/gen_api_types.sh` |
| add a setting | `core/*_settings.py`, `Store`, `schemas.Settings`, `app.py` | read it leniently, and reload it in `VisionService` |
| add an address to the API | `api/app.py`, with its answer in `api/schemas.py` | `user: User`, or it is open to everybody; `scripts/gen_api_types.sh` |
| add a column or a table | `db/models.py` and a new file in `db/migrations/versions/` | a backup of the old version must still restore |
| use another model | `scripts/fetch_model.sh`, and `START_SCORES` in `vision/tracker.py` | count cars by hand and compare ([accuracy.md](accuracy.md)) |
| make something quicker | measure first: `trafficpi-vision dry-run`, or the sums in [dev-setup.md](dev-setup.md) | nothing slow in the camera loop |

Next: [dev-setup.md](dev-setup.md) to set up and run it, [security.md](security.md) for what is protected from whom, [accuracy.md](accuracy.md) for how well it counts, [operations.md](operations.md) to look after one that is running.
