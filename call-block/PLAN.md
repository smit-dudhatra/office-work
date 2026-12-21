# Call Blocker App: Roadmap and Tech Stack

Working title: **CallBlock**. Pick a final name of your own before any public release, and
don't reuse the name, icon or screenshots of the app that inspired this one ("Calls Blacklist").

Goal: an Android app that rejects unwanted calls using your own rules (blacklist, whitelist,
hidden numbers, unknown callers, schedule) and keeps a log of what it blocked.

Status: **planning only**. No code is written until the plan is agreed.

---

## 1. Decisions so far

| Question                | Decision                                     | Why                                                                                 |
|-------------------------|----------------------------------------------|-------------------------------------------------------------------------------------|
| Platform                | Android only                                 | Android lets apps screen calls with rules. iOS only allows a fixed list of numbers. |
| Version 1 scope         | Calls only (SMS later)                       | To block SMS, the app must become the default SMS app, which means building a full messenger. |
| Tech stack              | Kotlin + Jetpack Compose                     | The blocking part has to be native Android anyway. One language covers the whole app. |
| Minimum Android version | Android 10                                   | The official call-screening feature for normal apps starts at Android 10, and it covers most phones in use today. |
| Release goal            | Your own phone first, Google Play later      | Version 1 is done when it works well on your phone. Publishing is a later phase.    |
| How we work             | Claude writes the code, you review and test  | You learn by reading, running and changing the code, without getting stuck on setup. |

---

## 2. What version 1 does

- **On/off switch** for all blocking.
- **Blacklist:** block one exact number, or every number that starts with a prefix (for example +92 or 140).
- **Whitelist:** numbers that are never blocked, whatever the other rules say.
- **Block private/hidden numbers** (callers with no caller ID).
- **Block mode:**
  - *Blacklist only:* block only numbers that match a blacklist rule.
  - *Strict:* block everyone who is not in your contacts or on your whitelist.
- **Schedule:** blocking runs only on chosen days and hours (for example 22:00 to 07:00).
- **Blocked-call log** with an "unblock this number" action.
- **Notification** when a call is blocked (can be turned off).

Not in version 1 (see section 10): SMS blocking, profiles, password lock, backup/restore,
blocking saved contacts and the Google Play release.

---

## 3. How call blocking works on Android

From Android 10, an app can ask the user for the **call screening role**. Android shows a
system dialog, and the user taps "Set as default". After that, when a call comes in from a
number that is **not in the user's contacts**, Android asks our app whether to allow or block
the call, *before the phone rings*. Our app answers "block" or "allow", and Android does the rest.

```
 Incoming call
      |
      v
+---------------------+   caller saved   +------------------------------+
| Android             | ---------------> | Phone rings normally         |
|                     |  in contacts     | (our app is never asked)     |
+---------------------+                  +------------------------------+
      | caller NOT in contacts
      v
+-----------------------------------+
| Our call screening service        |
| (Android starts it for each call) |
+-----------------------------------+
      |
      v
+-----------------------------------+
| Rule check                        |
| (number, hidden?, time, rules)    |
+-----------------------------------+
       /                    \
    BLOCK                  ALLOW
      |                      |
      v                      v
+---------------------+  +---------------------+
| reject the call     |  | phone rings         |
| save to log         |  | normally            |
| show notification   |  +---------------------+
+---------------------+
```

Three things to know:

1. **Our app is never asked about saved contacts.** Android does this on purpose, so the
   app cannot block a saved contact in version 1. (The workaround for users: delete the contact.)
   One upside: every call that reaches us is from an unknown number, so "Strict" mode needs
   no contacts permission.
2. **Only one app can hold the call screening role at a time.** If the user already has
   another blocker or caller-ID app (Truecaller, for example), ours replaces it.
3. **Answer fast.** Android waits only a few seconds for our answer, so checking the rules
   must be quick: a small database read, and no internet calls.

The app needs three main pieces to make this work:

- **A call screening service:** the part Android starts on its own for each incoming call,
  even when the app is closed.
- **An entry in the app's manifest** (the app's "ID card" file) that tells Android this
  service exists and that only Android may start it.
- **A "Turn on blocking" button** that opens Android's system dialog to give our app the
  call screening role.

---

## 4. Tech stack

| Layer                | Choice                                        | What it does / why                                                         |
|----------------------|-----------------------------------------------|----------------------------------------------------------------------------|
| Language             | Kotlin                                        | Google's official Android language                                         |
| UI                   | Jetpack Compose + Material 3                  | Modern way to build screens in code, and what Google's beginner course teaches |
| Navigation           | Navigation Compose                            | Moving between screens (Home, Rules, Log, Settings)                        |
| Database             | Room                                          | Stores rules and the blocked-call log. Screens refresh on their own when data changes |
| Settings storage     | DataStore                                     | Small settings: on/off, mode, schedule                                     |
| Background work      | Kotlin Coroutines + Flow                      | Runs database work without freezing the screen                             |
| Call blocking        | Android's Call Screening Service + Role Manager | The official call-screening feature (Android 10+)                         |
| Phone numbers        | libphonenumber (Android version)              | Makes "+91 98765 43210" and "098765 43210" match as the same number        |
| Notifications        | AndroidX Notifications                        | "Blocked a call from ..." alerts                                           |
| Dependency wiring    | Simple manual setup (no extra library)        | Less hidden "magic" while learning. Switch to Hilt later if the app grows. |
| Tests                | JUnit for the rule check                      | The blocking rules are plain logic, so they are easy to test               |
| Build                | Gradle (set up by the new-project template)   | Builds the app                                                             |
| Tools                | Android Studio, emulator, your own phone, Git | Everything you need to build and test                                      |

### Why not Flutter or React Native?

Both are good for apps that are mostly screens and network calls. In this app, the core
feature is a native background service that Android starts on its own when a call arrives,
even if the app isn't open. With Flutter or React Native you would still write that service in
Kotlin, then add a bridge between two languages. Since we are Android-only, that only adds
complexity. If you want iOS later, iOS blocking is a separate, much more limited feature (a
CallKit extension) and would be written in Swift anyway.

### Permissions in version 1

| Permission                         | Why                           | Notes                                 |
|------------------------------------|-------------------------------|---------------------------------------|
| Call screening role                | Lets us screen calls          | The user grants it in a system dialog |
| Notifications (Android 13+)        | "Call blocked" notifications  | Optional: blocking works without it   |

That is all. Version 1 does **not** need access to the call log, contacts, phone state or
SMS. Google Play restricts several of those, so avoiding them now keeps the later Play
release simple.

---

## 5. Architecture

```
+----------------------------------- app ------------------------------------+
|                                                                            |
|   Screens                                   Call screening service         |
|   Home | Rules | Log | Settings             (Android starts it per call)   |
|          |                                            |                    |
|          v                                            v                    |
|   Screen logic (ViewModels)                      Rule check                |
|   (what each screen shows)              (plain logic, unit-tested)         |
|          |                                            |                    |
|          +----------------------+---------------------+                    |
|                                 v                                          |
|                     Data layer (Repository)                                |
|                           /          \                                     |
|                          v            v                                   |
|                 Room database        DataStore                             |
|              (rules, blocked log)   (settings, schedule)                   |
|                                                                            |
+----------------------------------------------------------------------------+
```

- **Screens** only show data and pass what the user taps to the screen logic.
- **Rule check** takes the facts (number, hidden or not, current time, rules, settings) and
  returns BLOCK or ALLOW with a reason. It has no Android parts, so it is easy to test.
- **Data layer** is the single place that reads and writes data.

---

## 6. Data model

**Rules** (the blacklist and whitelist share one list)

| Field       | Meaning                              | Example        |
|-------------|--------------------------------------|----------------|
| id          | Unique number                        | 1              |
| list        | BLOCK (blacklist) or ALLOW (whitelist) | BLOCK        |
| match type  | EXACT or STARTS WITH                 | STARTS WITH    |
| value       | The number or prefix (normalized)    | +92            |
| label       | Optional note                        | "Spam prefix"  |
| created at  | When it was added                    | 21 Dec 2026    |

**Blocked calls**

| Field       | Meaning                              | Example              |
|-------------|--------------------------------------|----------------------|
| id          | Unique number                        | 1                    |
| number      | Caller number (empty if hidden)      | +919876543210        |
| reason      | Which rule blocked it                | "Blacklist: +92*"    |
| time        | When the call came                   | 21 Dec 2026, 23:14   |

**Settings**: blocking on/off, mode (Blacklist only / Strict), block hidden numbers,
notifications on/off, schedule on/off, schedule days, start time, end time.

---

## 7. Blocking decision (the rule check)

The rules are checked from top to bottom. The first rule that matches decides.

```
Blocking switched off? ---------------------------------- yes --> ALLOW
   | no
   v
Schedule on, and now is outside the schedule? ----------- yes --> ALLOW
   | no
   v
Number matches a whitelist rule? ------------------------ yes --> ALLOW
   | no
   v
Hidden/private number, and "block hidden" on? ----------- yes --> BLOCK
   | no
   v
Number matches a blacklist rule (exact or starts-with)? - yes --> BLOCK
   | no
   v
Mode is Strict? ----------------------------------------- yes --> BLOCK
   | no
   v
ALLOW
```

Only incoming calls are checked. Android also reports outgoing calls to the service, and
those are always allowed.

---

## 8. Project layout

The project is created with Android Studio's **New Project > Empty Activity** template, inside
`d:\office-work\call-block`. Before any public release we need a unique package name of your
own, such as com.yourname.callblock. (Google Play rejects names that start with com.example.)

```
call-block/
  PLAN.md          <- this plan
  app/
    blocking/      <- call screening service, rule check, phone number helpers
    data/          <- database (rules, blocked calls) and settings storage
    notify/        <- "call blocked" notifications
    ui/            <- screens: Home, Rules, Log, Settings, first-run intro
  tests/           <- tests for the rule check
```

---

## 9. Roadmap

### How each phase will go

```
+-------------------+     +-------------------+     +-------------------+
| Claude writes the | --> | You read it, ask  | --> | You run it on the |
| phase + explains  |     | questions         |     | emulator / phone  |
+-------------------+     +-------------------+     +-------------------+
                                                              |
                                                              v
+-------------------+     +-------------------+     +-------------------+
| Next phase        | <-- | Save to Git       | <-- | You make one      |
|                   |     | (commit)          |     | small change      |
+-------------------+     +-------------------+     +-------------------+
```

### Timeline

```
Phase 0     Phase 1     Phase 2      Phase 3      Phase 4      Phase 5      Phase 6
Setup &  -> Spike   --> Blacklist -> Modes &  --> Log &    --> Schedule --> Polish &
basics      (prove      + database   whitelist    notifs       + settings   daily use
            blocking)
~1 wk       1-2 days    3-5 days     3-5 days     3-5 days     3-5 days     ~1 wk
```

The estimates assume about 1 to 2 hours a day: roughly 5 to 7 weeks in total. Most of that
time goes to reading, testing and learning, since Claude writes the code.

### Phase 0: Setup and basics (~1 week)
- [ ] Install Android Studio and create an emulator (a recent Pixel phone image).
- [ ] Turn on Developer options and USB debugging on your phone. Check that it runs Android 10 or newer.
- [ ] Learn the Kotlin basics: variables, functions, classes, null safety, lists.
- [ ] Learn the Compose basics: the first units of "Android Basics with Compose" (see section 14).

**Done when:** you can run a sample app on both the emulator and your phone, and change some
text in it yourself.

### Phase 1: Spike, prove blocking works (1-2 days)
Do the hardest part first, before building any screens.
- [ ] A bare app with one "Turn on blocking" button that asks for the call screening role.
- [ ] A call screening service that blocks one fixed test number.
- [ ] Fake an incoming call with the emulator's phone controls.

**Done when:** a call from the test number is rejected, and other numbers ring.

### Phase 2: Blacklist with a database (3-5 days)
- [ ] Database for rules.
- [ ] Rules screen: list, add, edit and delete numbers (exact number or "starts with").
- [ ] Numbers are cleaned up (normalized) so that different formats of the same number match.
- [ ] The service checks incoming calls against the saved rules.

**Done when:** you add a number in the app, call from it, and the call is blocked.

### Phase 3: Block modes + whitelist (3-5 days)
- [ ] Whitelist in the Rules screen (two tabs: Blocked / Allowed).
- [ ] Option to block hidden numbers.
- [ ] Choice between the Blacklist-only and Strict modes.
- [ ] The full rule check from section 7, with tests for every branch.

**Done when:** all rule-check tests pass, and each mode behaves correctly on the emulator.

### Phase 4: Blocked-call log + notifications (3-5 days)
- [ ] Every blocked call is saved to the log.
- [ ] Log screen: newest first, shows the reason, and has a "clear log" button.
- [ ] Notification "Blocked call from X" with an **Unblock** button.

**Done when:** a blocked call appears in the log and as a notification, and Unblock works.

### Phase 5: Schedule + settings (3-5 days)
- [ ] Settings screen: master switch, mode, block hidden numbers, notifications.
- [ ] Schedule: days of the week plus start and end times, including windows that cross
      midnight (for example 22:00 to 07:00).
- [ ] Home screen: a big on/off switch, a status line ("Blocking active until 07:00") and a
      count of calls blocked today.

**Done when:** blocking turns on and off by itself according to the schedule (test this by
changing the emulator clock).

### Phase 6: Polish + daily use (~1 week)
- [ ] First-run screen that explains why the app needs the call screening role.
- [ ] Clear messages when the role isn't granted or another app has taken it.
- [ ] Your own app name and icon, and a dark theme.
- [ ] Install it on your phone and use it every day for a week.

**Done when:** a week of daily use with no wrongly blocked calls and no spam getting through
that matches your rules.

---

## 10. Later phases (after version 1)

| Feature                   | Effort | Notes                                                                                    |
|---------------------------|--------|------------------------------------------------------------------------------------------|
| Backup / restore          | Small  | Export rules to a file, and import them on a new phone                                   |
| Quick Settings tile       | Small  | Turn blocking on/off from the notification shade                                         |
| Password / fingerprint lock | Small | So that others can't change your rules                                                   |
| Profiles (Work / Sleep)   | Medium | Named sets of rules with their own schedule, one active at a time                        |
| Google Play release       | Medium | See section 12                                                                           |
| Block saved contacts      | Large  | Only possible if the app becomes the **default phone app** (a full dialer). Research first. |
| SMS blocking              | Large  | The app must become the **default SMS app**: inbox, conversations, sending, MMS. Google Play also restricts SMS permissions. |

---

## 11. Testing

- **Automatic tests** for the rule check: every branch in section 7, plus number formats
  (with and without the country code, spaces and dashes).
- **Emulator:** its phone controls (Extended Controls > Phone) can fake an incoming call
  from any number. Change the emulator clock to test the schedule.
- **Real phone:** test with a friend's phone, or a second SIM.
- **Edge cases:** hidden numbers, international numbers, dual-SIM phones, schedules that
  cross midnight, and the role taken away by another app.

---

## 12. Later: Google Play release checklist

- [ ] Google Play developer account (one-time fee, currently $25).
- [ ] New personal accounts must run a **closed test** before going public (currently at
      least 12 testers for 14 days; check the current rule at the time).
- [ ] Privacy policy page. The app keeps all data on the phone only.
- [ ] Data safety form: no data collected or shared.
- [ ] Store listing: your own name, icon, screenshots and description.
- [ ] Signed release build, with the signing key backed up safely.

---

## 13. Risks and open questions

| Risk / question                                        | Plan                                                         |
|--------------------------------------------------------|--------------------------------------------------------------|
| Saved contacts can't be blocked                        | Explain it in the app; consider the dialer route later       |
| Another app (for example Truecaller) holds the screening role | Show it on the Home screen and offer to turn blocking on again |
| Number formats differ by country                       | Phone-number library, using the SIM's country as the default |
| Answer too slow, so the call rings anyway              | Keep the rule check small and fast                           |
| Phone-brand quirks (Samsung, Xiaomi, ...)              | Test on your real phone in Phase 6                           |
| Final app name / package name                          | **Open:** decide before the Google Play release              |

---

## 14. Learning resources

- Android Basics with Compose (free course): https://developer.android.com/courses/android-basics-compose/course
- Kotlin getting started: https://kotlinlang.org/docs/getting-started.html
- Screen calls (official guide): https://developer.android.com/develop/connectivity/telecom/dialer-app/screen-calls
- Room with Compose (codelab): https://developer.android.com/codelabs/basic-android-kotlin-compose-persisting-data-room
