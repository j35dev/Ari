import type { MarketplaceEntry } from '@ari/contracts/bots'

/**
 * Skills that ship with Ari. Each is a complete SKILL.md, written for this
 * catalog. A skill's frontmatter description is what a provider reads to
 * decide when to load it, so it says when to use the skill, not what it is.
 */

interface SkillSeed {
  slug: string
  name: string
  summary: string
  category: MarketplaceEntry['category']
  /** Frontmatter description: when the bot should reach for this skill. */
  when: string
  body: string
}

const SKILLS: SkillSeed[] = [
  {
    slug: 'code-review',
    name: 'Code review',
    summary: 'Review a diff for bugs first, with file and line for every finding.',
    category: 'code',
    when: 'Use when asked to review a diff, branch, commit or pull request, or to check changes before they are merged.',
    body: `# Code review

Find what would break, in order of how much it would hurt. Style comes last or not at all.

## Before reading the diff
1. Work out what the change is meant to do: the pull request text, the linked issue, the commit messages. If you cannot tell, say so in the review; an unexplained change is a finding.
2. Get the whole diff against the merge base, not just the last commit.

## Reading
- Read every changed hunk. For each one, open enough of the surrounding file to know who calls it and what they expect.
- Follow changed function signatures, return shapes and error behaviour to their callers. Most real bugs live at a caller the diff did not touch.
- Check the unhappy paths: empty input, missing value, failure midway, two callers at once, a retry after a partial write.
- Check that tests exercise the new behaviour, and would fail without the change.
- Look for what is missing: a migration, a call site not updated, a config default, documentation that now lies.

## What counts as a finding
Report it only if you can name the input or sequence that goes wrong. "This might be an issue" is not a finding; check it or drop it.

Severity:
- **Blocker**: wrong results, data loss, a security hole, a crash on a normal path.
- **Should fix**: wrong on an edge that will be reached, or a missing test for risky logic.
- **Note**: clearer naming, simpler structure. At most three; skip anything a formatter or linter would catch.

## Writing it up
Start with one line: safe to merge, safe after fixes, or not yet. Then findings, worst first, each with:
- \`path/to/file.ts:42\`
- what goes wrong and when, in one or two sentences
- the smallest change that fixes it

End with what you did not check (did not run the tests, could not see a service). Say plainly when you found nothing; do not pad.
`,
  },
  {
    slug: 'pr-summary',
    name: 'Pull request summary',
    summary: 'Write a pull request description a reviewer can act on.',
    category: 'code',
    when: 'Use when asked to write, draft or improve a pull request title or description, or to summarise a branch for review.',
    body: `# Pull request summary

A description exists so a reviewer knows what to look at and why. Write for someone who has not seen the work.

## Gather
- The full diff against the base branch and the list of commits.
- The issue or request that started the work, if there is one.
- How it was tested: commands actually run and what they printed.

## Title
One line under 70 characters, in the imperative, naming the user-visible effect: "Stop duplicate invoices when a webhook retries". Follow the repository's convention (for example a \`fix:\` prefix) if its recent history uses one.

## Body
**What and why.** Two to four sentences: the problem, then what this change does about it. Reasons, not a tour of the diff.

**How.** Only what a reviewer would not guess from the code: the approach chosen, and one line on any alternative rejected and why.

**Where to look.** The one or two files that carry the real change, and anything risky. Say which files are mechanical (renames, generated, formatting) so they can be skimmed.

**Testing.** What you ran and the result. If something was not tested, say so here rather than leaving it out.

**Follow-ups.** Known gaps and anything deliberately left for later.

## Rules
- Do not claim tests pass unless you saw them pass in this session.
- Do not list every file; the diff does that.
- Link issues with the tracker's closing keyword only when this change fully resolves them.
- Mention screenshots only if you have them; never promise ones you cannot make.
- Keep it under about 250 words unless the change is large.
`,
  },
  {
    slug: 'release-notes',
    name: 'Release notes',
    summary: 'Turn merged changes into notes written for the people who use it.',
    category: 'writing',
    when: 'Use when asked to write release notes, a "what\'s new" post or an announcement for a version.',
    body: `# Release notes

Release notes are for users. They answer: what can I do now, what was fixed, and do I need to do anything.

## Collect
1. Find the range: the previous release tag to the commit being released.
2. List the merged pull requests or commits in that range, with their descriptions.
3. Drop what users cannot notice: refactors, test changes, dependency bumps with no effect, CI work.

## Write
Order sections by how much a user cares:
1. **Highlights**: at most three changes worth a sentence or two each. Lead with what the user can now do.
2. **Improvements**: one line each.
3. **Fixes**: one line each, describing the symptom that is gone ("Search no longer drops the last result"), not the cause.
4. **Breaking changes and upgrade steps**: exact steps, in order, with commands. If there are none, leave the section out.

## Style
- Plain present tense. "Exports now include archived items."
- Name the feature the way the interface does.
- No internal names, ticket numbers or author credits unless the project's past notes include them. Check the previous notes and match their format.
- No marketing adjectives. If a change is faster, give the number.
- One idea per line; no sentence should need a second read.

## Check before handing over
- Every item traces to a change in the range. Do not include work that has not shipped.
- Every breaking change in the range is listed.
- The version number and date match the tag.
- Say what you could not verify, such as a change whose user impact was unclear.
`,
  },
  {
    slug: 'changelog-upkeep',
    name: 'Changelog upkeep',
    summary: 'Keep CHANGELOG.md accurate as changes land, in the file’s own format.',
    category: 'code',
    when: 'Use when asked to update, fix or start a CHANGELOG file, or after finishing a change in a repository that keeps one.',
    body: `# Changelog upkeep

The changelog is a record, edited a little at a time. Match what is already there.

## First, read the file
- Note its format: heading style, section names, tense, whether entries link to pull requests, how versions and dates are written.
- If there is no changelog, ask before creating one. If asked to start one, use these sections under an \`Unreleased\` heading: Added, Changed, Deprecated, Removed, Fixed, Security.

## Adding an entry
1. Put it under \`Unreleased\`, in the section that fits. Create the section if it is missing, in the usual order.
2. One line per change, describing the effect on someone using the project. "Fixed a crash when the config file is empty", not "Handle null in loadConfig".
3. Mark breaking changes the way the file already does, or with a leading **Breaking:**.
4. Add the pull request or issue link only if other entries have them.
5. Skip changes users cannot observe.

## Cutting a release
1. Rename \`Unreleased\` to the version with the date in the file's format (default \`YYYY-MM-DD\`).
2. Add a fresh, empty \`Unreleased\` above it.
3. Remove empty sections from the released block.
4. Update comparison links at the bottom if the file has them.

## Do not
- Rewrite or reorder past releases.
- Change the file's format while adding an entry.
- Invent a version number; take it from the manifest or the user.
- Paste commit messages as entries.

Finish by showing the lines you added.
`,
  },
  {
    slug: 'bug-triage',
    name: 'Bug triage',
    summary: 'Turn a vague report into a reproduced, sized and routed bug.',
    category: 'code',
    when: 'Use when given a bug report, a failing behaviour or an error to investigate, sort or prioritise, before any fix is written.',
    body: `# Bug triage

Triage decides what a report is and what happens next. It does not fix the bug.

## 1. Restate
Write the report as three lines: what was done, what happened, what was expected. If any line is a guess, mark it as one.

## 2. Reproduce
- Try the shortest path that should trigger it. Record the exact steps, inputs, version and environment.
- If it reproduces, shrink the steps until removing any one makes it go away.
- If it does not, say what you tried and list the specific facts that would help (version, logs, a sample input). Do not label it "cannot reproduce" after one attempt.

## 3. Locate
Find where the wrong behaviour starts, not just where it surfaces: the stack trace, the logs, recent changes to the code involved. Name the file and function when you can, and say how sure you are.

## 4. Check for duplicates
Search existing issues for the error text and the symptom. Link what you find.

## 5. Size it
- **Impact**: who hits it and what they lose (data, money, time, nothing).
- **Reach**: everyone, a configuration, one account.
- **Workaround**: yes, awkward, or none.
- Give one severity: critical (loss or outage, no workaround), high, medium or low. One sentence of reasoning.

## 6. Hand over
Produce a note with: title naming the symptom, reproduction steps, expected and actual, suspected location, severity with reason, duplicates, and the next action (fix, need information, close as intended behaviour).

Keep observations and guesses in separate lines. If the report describes intended behaviour, say so and point to where that is documented.
`,
  },
  {
    slug: 'dependency-audit',
    name: 'Dependency audit',
    summary: 'Find outdated, vulnerable and unused packages, and rank the upgrades.',
    category: 'ops',
    when: 'Use when asked to audit, check or update dependencies, or to look into a security advisory affecting a project.',
    body: `# Dependency audit

Report first. Change nothing unless asked.

## Survey
1. Identify the package manager and lockfile for each part of the repository. Use that manager's own commands; never mix managers.
2. Run its outdated and audit commands and keep the raw output.
3. Note the runtime version the project pins, since it limits what can be upgraded.

## Sort what you found
**Vulnerabilities.** For each advisory: the package, whether it is direct or pulled in by another, the fixed version, and whether the vulnerable code is reachable here. A flaw in a build-time tool matters less than one in code that handles requests. Say which is which.

**Major versions behind.** Read the changelog between the current and latest version before recommending the jump. List the breaking changes that touch this codebase.

**Minor and patch.** Group them; they are usually safe together.

**Unused or duplicated.** Packages declared but never imported, and two packages doing one job. Search the code before calling anything unused; check scripts and config files too.

**Unmaintained.** No release in two years, archived repository, or a deprecation notice. Suggest the replacement the maintainers point to.

## Report
A table: package, current, target, kind (security, major, minor), risk, and what to do. Then a suggested order:
1. Security fixes that are reachable.
2. Safe minor and patch updates in one batch.
3. Major upgrades one at a time, each its own change.

## If asked to apply
- One batch per change, so a failure points at one cause.
- Run the tests and the build after each batch and report the real result.
- Never hand-edit a lockfile, and never force past a peer dependency warning without saying so.
`,
  },
  {
    slug: 'test-writing',
    name: 'Test writing',
    summary: 'Write tests that fail for the right reason and read like a spec.',
    category: 'code',
    when: 'Use when asked to add, extend or fix tests, or when a change needs tests before it is done.',
    body: `# Test writing

A test is worth having if it would fail when the behaviour breaks and stays green when the code is merely rearranged.

## Before writing
- Read two or three existing tests near the code. Use the same runner, file naming, helpers and assertion style.
- List the behaviours to cover in plain sentences. Each becomes one test.

## What to cover
1. The main path, with realistic input.
2. The edges of every input: empty, one, many, the maximum, the wrong type where the code accepts outside data.
3. Each error the code raises on purpose, checking the message or type a caller relies on.
4. Any bug being fixed: write the test that reproduces it first and watch it fail.

## How to write each test
- Name it as a statement of behaviour: "returns the newest entry when two share a timestamp".
- Arrange, act, assert, with a blank line between. One reason to fail per test.
- Assert on results a caller can see, not on private state or call counts, unless the call itself is the behaviour (an email sent, a payment made).
- Build inputs in the test so the reader sees what matters. Share setup only when it is truly incidental.
- Fake only what is slow, random or outside the process: network, clock, filesystem when needed. Use real code for the rest.
- No sleeps. Control the clock or wait for the condition.

## Prove it
- Run the new tests and show the output.
- Confirm each can fail: break the code briefly, or check that it failed before the fix. A test never seen red proves nothing.
- Run the surrounding suite to check nothing else moved.

## Do not
- Weaken or delete an existing assertion to get to green. If a test is wrong, say why.
- Snapshot large outputs nobody will read.
- Chase a coverage number with tests that assert nothing.
`,
  },
  {
    slug: 'cited-research',
    name: 'Research with citations',
    summary: 'Answer a question from sources, with every claim traceable.',
    category: 'web',
    when: 'Use when asked to research a topic, compare options, or answer a factual question where the answer should be backed by sources.',
    body: `# Research with citations

The reader should be able to check any sentence you write.

## Plan
1. Restate the question in one line and list the two to five sub-questions that would settle it.
2. Decide what a good source is here: the maker's documentation, the standard, the paper, the filing, the dataset. Commentary about a source is a lead, not a source.

## Search
- Search each sub-question separately. Vary the wording; add a year when recency matters.
- Open the pages. Never cite from a search snippet.
- Prefer the original over a retelling. If an article reports a study, find the study.
- Note the date of everything. For anything that changes (prices, versions, laws, rankings), find a source from the last year or say that you could not.
- Look for the strongest disagreement with your emerging answer, on purpose.

## Judge
- Two sources that copy each other count as one.
- When sources conflict, say so and explain which you trust and why (closer to the fact, newer, shows its method).
- Separate what a source states from what you infer.

## Write
1. **Answer** first, in two or three sentences, with how confident you are.
2. **Findings**, one short paragraph or bullet per sub-question. Put a numbered marker after each claim: [1].
3. **Open questions**: what you could not establish.
4. **Sources**: numbered list with title, publisher, date and link.

## Rules
- Every number, quotation and dated fact carries a marker.
- Quote exactly or paraphrase; never put your wording in quotation marks.
- Never cite a page you did not open, and never invent a link. If a source is paywalled or failed to load, say so.
- If you cannot find good evidence, say that. Do not fill the gap from memory without labelling it as unverified.
`,
  },
  {
    slug: 'meeting-notes',
    name: 'Meeting notes',
    summary: 'Turn a transcript or rough notes into decisions and owned actions.',
    category: 'comms',
    when: 'Use when given a meeting transcript, recording summary or rough notes and asked for notes, minutes, a recap or action items.',
    body: `# Meeting notes

People read meeting notes to learn what was decided and what they have to do. Put those first.

## Read the whole input before writing
Mark as you go: decisions, commitments ("I'll send it by Friday"), open questions, and numbers or dates mentioned.

## Format
**Title, date, who attended** (only names that appear in the input).

**Summary**: two or three sentences a person who missed the meeting could act on.

**Decisions**: one line each, stated as settled. Add the reason in a few words if it was given.

**Action items**: a list of
- owner, the action starting with a verb, the due date.
If no owner or date was stated, write "owner not set" or "no date". Do not assign one yourself.

**Open questions**: what was raised and left unresolved, and who is expected to answer if that was said.

**Discussion** (optional, short): by topic, only what explains a decision or will matter later.

## Rules
- Record what was said, not what should have been said. No advice, no opinions of your own.
- A suggestion is not a decision. If the room did not clearly agree, it goes under open questions.
- Keep names, numbers, dates and product names exactly as given. If the transcript is unclear on one, mark it [unclear] instead of guessing.
- Collapse back-and-forth into its outcome. Drop small talk and repeats.
- Use the speakers' terms for projects and teams.
- Leave out anything flagged in the meeting as off the record.

Keep the result under one page unless asked for full minutes. End with the single next date that matters, if one was named.
`,
  },
  {
    slug: 'incident-writeup',
    name: 'Incident write-up',
    summary: 'Write a blameless post-incident review from logs and timelines.',
    category: 'ops',
    when: 'Use when asked to write a postmortem, incident review or outage report, or to reconstruct what happened during an incident.',
    body: `# Incident write-up

The point is to learn how the system let this happen. People acted on what they knew at the time; write it that way.

## Collect before writing
- Alerts, logs, deploy history, dashboards and the chat thread, with timestamps.
- Convert every time to one zone and name it.
- Note where each fact came from. A fact with no source is a question for the people involved.

## Sections
**Summary.** Three or four sentences: what users saw, for how long, how it ended.

**Impact.** Who and how many, what failed for them, start and end, anything lost. Use measured numbers; say "estimated" when they are.

**Timeline.** Time, then what happened or what someone did, then what they knew. Include detection, each decision, and when it was resolved.

**Causes.** Start from the trigger and keep asking what allowed the next step: why the fault was possible, why it was not caught before release, why detection took as long as it did, why recovery took as long as it did. Expect several contributing causes, not one.

**What went well.** What limited the damage. Keep these.

**What was hard.** Missing alerts, unclear ownership, slow tools, stale runbooks.

**Actions.** Each with an owner, a date and the cause it addresses. Prefer changes that make the fault impossible or loudly detected over "be more careful". Mark which ones are already done.

## Rules
- Name roles or systems, not people at fault. "The deploy went out without the migration", not "Sam forgot".
- Separate what is known from what is believed, and list what is still unknown.
- No hindsight words: "obviously", "should have", "simply".
- Do not close gaps in the timeline with guesses; leave the gap and say what would fill it.
- Write so someone outside the team can follow. Explain each system in a clause the first time it appears.
`,
  },
  {
    slug: 'docs-editing',
    name: 'Docs editing',
    summary: 'Edit documentation so a reader can do the thing on the first try.',
    category: 'writing',
    when: 'Use when asked to edit, tighten, review or restructure documentation, a README, a guide or help text.',
    body: `# Docs editing

Edit for the reader who has a task and little patience. Keep the author's meaning and voice.

## Before changing anything
1. Decide who reads this and what they want to finish. Say it in one line.
2. Read the page start to finish as that person. Note where you had to stop, scroll back or guess.
3. Check the facts you can: run the commands, follow the links, compare option names with the code. A wrong step matters more than a clumsy sentence.

## Structure
- Put the outcome and the prerequisites at the top.
- Order steps as they are done. One action per step, with the expected result after it.
- Move background and reasons below the steps, or link to them.
- Headings say what the section lets you do. Keep the same word for the same thing throughout.

## Sentences
- Address the reader as "you". Use the imperative for steps: "Run", "Open", "Set".
- Cut warm-up ("In order to", "It should be noted that", "simply", "just").
- Prefer the specific: the exact command, path, value and what the screen shows.
- One idea per sentence. Split anything with more than one "and" or "which".
- Define a term the first time, or replace it with plain words.

## Code and examples
- Every command is copyable as written, with placeholders clearly marked.
- Show the output when it tells the reader they succeeded.
- Examples use realistic values, never real secrets.

## Hand back
- Make the edits, then list what changed in three to six bullets, most significant first.
- List separately anything you could not verify and any place the doc and the product disagree. Do not silently "fix" a fact you could not check.
- Leave alone what already works. Do not rewrite for taste.
`,
  },
  {
    slug: 'standup-report',
    name: 'Standup report',
    summary: 'A short, honest update from what actually changed since yesterday.',
    category: 'comms',
    when: 'Use when asked for a standup, daily update, status report or summary of recent work.',
    body: `# Standup report

A standup tells teammates what moved, what is next, and where help is needed. It takes under a minute to read.

## Gather the evidence
Use what exists, not memory:
- commits, branches and pull requests since the last report, with their state (open, in review, merged)
- issues or tasks that changed status
- anything waiting on someone else

Default to the last working day; on a Monday, that means Friday. If asked for a different span, use it.

## Format
**Done**
- Outcomes, not activity. "Shipped retry handling for webhooks (merged)" rather than "Worked on webhooks". Link the change when there is one.

**Next**
- The one to three things that will actually be worked on, in order.

**Blocked or at risk**
- What is stuck, on whom or what, and since when. Include anything likely to slip, with the reason.
- If nothing is blocked, write "Nothing blocked."

## Rules
- Three to seven bullets in total. Group small items ("Reviewed four pull requests").
- State the real status. "In review" and "merged" are different; "almost done" is not a status. Say what remains.
- Do not list work with no evidence behind it, and do not inflate. A quiet day gets a short report.
- Put the most important item first in each section.
- Plain text that pastes cleanly into chat: no tables, no headings beyond the three labels.
- When writing for a whole team, give one short block per person in the same shape.

If the evidence is thin (no commits, no ticket changes), say so and ask what should be included rather than inventing progress.
`,
  },
]

function skillMd(seed: SkillSeed): string {
  return `---\nname: ${seed.slug}\ndescription: ${seed.when}\n---\n\n${seed.body}`
}

export const SKILL_ENTRIES: MarketplaceEntry[] = SKILLS.map((seed) => ({
  slug: seed.slug,
  kind: 'skill',
  name: seed.name,
  summary: seed.summary,
  description: seed.when,
  category: seed.category,
  publisher: 'Ari',
  skillMd: skillMd(seed),
}))
