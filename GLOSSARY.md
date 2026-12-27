# Nuxt Audit Kit

Measures a locally running production build of a Nuxt app and reports, with evidence, whether it can be trusted before release. It measures and explains; it never changes the app.

## Language

**Check**:
One audit question with its own command, such as whether browser memory keeps growing. It gives exactly one **Result**.
_Avoid_: Test, scan, audit step

**Target**:
The built Nuxt app that a **Check** measures. It is always local.
_Avoid_: Site, project under test

**Run**:
One execution of one or more **Checks** against one **Target**, with its evidence kept together.
_Avoid_: Session, job

**Result**:
The outcome of a **Check**: `pass`, `warn`, `fail` or `invalid`.
_Avoid_: Verdict, status

**Invalid**:
The **Result** of a **Check** whose measurement can't be trusted. It says nothing about the **Target**.
_Avoid_: Error, inconclusive, failed run

**Report**:
The readable page for the developer, made from the same data an agent reads.
_Avoid_: Dashboard

**Suggestion**:
A likely next step shown beside a finding. It is a lead to investigate, never a proven cause.
_Avoid_: Fix, diagnosis

**Scenario**:
What a visitor does on one page, written in the config as a list of **Steps** and always replayed in the same way.
_Avoid_: Script, flow, journey

**Step**:
One action of a **Scenario**, such as a click, or an `expect` that shows that the action before it did something.
_Avoid_: Command, assertion

### Measuring memory

**Round**:
One fixed amount of work, repeated identically in size, with one reading at its end.
_Avoid_: Iteration, batch, cycle

**Warm-up**:
The first **Rounds** of a **Walk**, whose readings are thrown away because growth there is expected.
_Avoid_: Baseline

**Walk**:
A sequence of **Rounds** of one kind of work, with a name of its own. A **Check** can make any number of them. Both memory **Checks** make two: a **Repeat walk** and a **Fresh walk**.
_Avoid_: Session, soak, crawl

**Repeat walk**:
A **Walk** that visits the same pages in every **Round**.

**Fresh walk**:
A **Walk** that visits new pages of the same types in every **Round**, to expose memory kept per distinct page.

**Growth**:
A rise in memory after forced garbage collection that is larger than the noise of the readings.
_Avoid_: Leak, when it isn't confirmed

**Leak**:
**Growth** that continues through a second, separately judged set of **Rounds**.
_Avoid_: High memory
