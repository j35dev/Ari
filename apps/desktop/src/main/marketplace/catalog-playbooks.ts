import type { MarketplaceEntry } from '@ari/contracts/bots'

interface PlaybookSeed {
  slug: string
  name: string
  summary: string
  description: string
  category: MarketplaceEntry['category']
  publisher: string
  siteUrl: string
  when: string
  body: string
}

const PLAYBOOKS: PlaybookSeed[] = [
  {
    slug: 'linkedin-browser',
    name: 'LinkedIn',
    summary: 'Read your feed, research people and companies, find jobs and draft or publish posts.',
    description:
      'Connects LinkedIn through the bot’s own browser partition — no API keys or developer apps needed. Click "Open in bot’s browser" once to sign in, and the bot keeps its session across runs.',
    category: 'social',
    publisher: 'Browser playbook',
    siteUrl: 'https://www.linkedin.com',
    when: 'Use when working with LinkedIn: reading feeds, researching profiles or companies, searching jobs, drafting posts, or checking messages.',
    body: `# LinkedIn (Bot Browser)

Use your dedicated browser tab (\`bot:<id>\`) at https://www.linkedin.com.

## Rules
- If LinkedIn asks you to sign in or complete a verification check, stop immediately and ask the user to open your **Computer** tab and click **Take over** to sign in. Never guess credentials.
- Never publish a post, send a connection request, or send a DM without the user's explicit confirmation. Hand back drafts as \`ari-card\` blocks (\`type: "post"\`, \`platform: "linkedin"\` or \`type: "message"\`, \`channel: "LinkedIn"\`) so the user can review and edit first.
- Keep scrolling bounded: read the top items relevant to the request, extract concrete facts and links, and cite them in \`sources\`.
- Respect rate limits and avoid rapid automated clicking across dozens of profiles in one turn.
`,
  },
  {
    slug: 'x-browser',
    name: 'X (Twitter)',
    summary: 'Monitor timelines, mentions, bookmarks and trends, and draft or post updates.',
    description:
      'Connects X through the bot’s own persistent browser — no paid X API tier required. Sign in once from the bot’s Computer tab so the bot can read timelines, mentions and bookmarks.',
    category: 'social',
    publisher: 'Browser playbook',
    siteUrl: 'https://x.com',
    when: 'Use when checking X / Twitter timelines, mentions, bookmarks, accounts, or drafting and publishing posts.',
    body: `# X / Twitter (Bot Browser)

Use your dedicated browser tab at https://x.com.

## Rules
- If X shows a login wall or challenge, stop and ask the user to sign in via your **Computer** tab (**Take over**).
- Hand back every drafted tweet or thread as an \`ari-card\` of \`type: "post"\` with \`platform: "x"\` (stay within 280 weighted characters per post).
- Include primary source URLs in \`sources\` when summarizing news or threads.
- Never publish or reply automatically unless the user explicitly instructed you to post a specific approved draft.
`,
  },
  {
    slug: 'teams-browser',
    name: 'Microsoft Teams',
    summary: 'Read channels, chats and meeting recaps or transcripts in Teams on the web.',
    description:
      'Connects Microsoft Teams web in the bot’s own browser. Sign in once to let a bot summarize meeting transcripts, catch up on channel threads, and draft follow-up messages or action checklists.',
    category: 'meetings',
    publisher: 'Browser playbook',
    siteUrl: 'https://teams.microsoft.com',
    when: 'Use when reading Microsoft Teams chats, channels, calendar meetings, or meeting transcripts and recaps.',
    body: `# Microsoft Teams (Bot Browser)

Use your dedicated browser tab at https://teams.microsoft.com.

## Rules
- If Microsoft SSO or MFA is required, stop and ask the user to sign in via your **Computer** tab (**Take over**).
- For meeting summaries, extract:
  1. Key decisions made (as a \`doc\` card).
  2. Concrete action items with owners and due dates (as a \`checklist\` card).
  3. Any follow-up messages or emails needed (as \`message\` or \`email\` cards).
- Never send messages into a Teams channel or chat without explicit user approval.
`,
  },
  {
    slug: 'gmail-browser',
    name: 'Gmail',
    summary: 'Triage your inbox, search threads and draft replies in your voice.',
    description:
      'Connects Gmail through the bot’s own browser partition with no Google Cloud OAuth setup. Sign in once via Take over to let the bot scan unread mail, flag important threads and hand back reply drafts as email cards.',
    category: 'comms',
    publisher: 'Browser playbook',
    siteUrl: 'https://mail.google.com',
    when: 'Use when reading, searching, triaging, or drafting replies to emails in Gmail.',
    body: `# Gmail (Bot Browser)

Use your dedicated browser tab at https://mail.google.com.

## Rules
- If Google asks to sign in or verify, stop and ask the user to sign in via your **Computer** tab (**Take over**).
- When triaging, ignore newsletters and automated receipts unless asked. Surface only messages that need a reply, decision, or deadline action.
- Hand back drafted replies as \`ari-card\` blocks of \`type: "email"\` with \`to\`, \`subject\`, and \`body\`.
- Never click Send or delete emails unless the user explicitly asked you to.
`,
  },
  {
    slug: 'gcal-browser',
    name: 'Google Calendar',
    summary: 'Check upcoming meetings, find open slots and prepare pre-meeting briefs.',
    description:
      'Connects Google Calendar in the bot’s own browser. Useful for daily briefings, pre-meeting attendee research, and finding open time slots.',
    category: 'productivity',
    publisher: 'Browser playbook',
    siteUrl: 'https://calendar.google.com',
    when: 'Use when checking today’s or upcoming calendar events, scheduling availability, or preparing meeting briefs.',
    body: `# Google Calendar (Bot Browser)

Use your dedicated browser tab at https://calendar.google.com.

## Rules
- If sign-in is needed, ask the user to sign in via your **Computer** tab (**Take over**).
- Report event times clearly in the user's local time zone.
- For daily briefings, combine calendar events with any relevant prep notes or links in a single \`doc\` or \`checklist\` card.
`,
  },
  {
    slug: 'slack-browser',
    name: 'Slack',
    summary: 'Catch up on channels, mentions and threads in Slack on the web.',
    description:
      'Connects Slack through the bot’s own browser without needing workspace admin approval for a Slack App. Sign in once via Take over.',
    category: 'comms',
    publisher: 'Browser playbook',
    siteUrl: 'https://app.slack.com',
    when: 'Use when reading Slack channels, mentions, threads, or drafting Slack replies.',
    body: `# Slack (Bot Browser)

Use your dedicated browser tab at https://app.slack.com.

## Rules
- If sign-in or workspace selection is needed, ask the user to sign in via your **Computer** tab (**Take over**).
- Summarize unread channels concisely: decisions, blockers, and mentions of the user first.
- Draft replies as \`ari-card\` blocks of \`type: "message"\` with \`channel\` set to the Slack channel or person. Never post directly without confirmation.
`,
  },
  {
    slug: 'jobs-browser',
    name: 'Job Boards & Career Pages',
    summary: 'Scan job boards and company career pages against your resume and preferences.',
    description:
      'A playbook for searching job boards (LinkedIn Jobs, Wellfound, YC Work at a Startup, Greenhouse, Lever) using fast web fetch first and the bot’s browser when login or filters are needed.',
    category: 'life',
    publisher: 'Browser playbook',
    siteUrl: 'https://www.ycombinator.com/jobs',
    when: 'Use when searching for job openings, matching roles against the user’s resume or criteria, or drafting tailored outreach.',
    body: `# Job Boards & Career Pages

## Workflow
1. First check your \`knowledge/\` folder for the user's resume, portfolio, or target role criteria, and check your memory for preferences (location, remote, comp, stack, dealbreakers).
2. Prefer \`web_search\` and \`web_fetch\` for public career pages (Greenhouse, Lever, Ashby, YC Jobs); use your browser tab only for boards requiring login or dynamic filters.
3. Deduplicate against roles you have already reported in earlier turns.
4. Return matching roles in an \`ari-card\` of \`type: "links"\` (each item: role + company as \`title\`, direct apply \`url\`, and a 1-line fit reason as \`note\`).
5. For top matches, also draft a concise outreach \`email\` or \`message\` card tailored to the hiring manager or recruiter.
`,
  },
  {
    slug: 'reddit-browser',
    name: 'Reddit & Communities',
    summary: 'Track subreddits, product mentions, user pain points and discussions.',
    description:
      'Monitors Reddit communities and threads for product feedback, brand mentions, or niche topics, handing back curated links and reply drafts.',
    category: 'social',
    publisher: 'Browser playbook',
    siteUrl: 'https://www.reddit.com',
    when: 'Use when monitoring Reddit subreddits, searching discussions for brand mentions or user questions, or drafting helpful replies.',
    body: `# Reddit & Communities

## Workflow
- Prefer \`web_search\` (e.g. \`site:reddit.com\`) and \`web_fetch\` on public threads first; use your browser tab when logged-in feeds or comment sorting are needed.
- Surface high-signal threads as a \`links\` card with a crisp note on why each thread matters.
- When drafting replies, match the subreddit's tone: genuinely helpful, non-promotional, and concise (\`type: "message"\`, \`channel: "Reddit"\`).
`,
  },
  {
    slug: 'product-hunt-browser',
    name: 'Product Hunt & Launches',
    summary: 'Track daily launches, competitors, maker comments and category trends.',
    description:
      'Follows Product Hunt and launch communities to spot competitors, inspiration, and launch opportunities.',
    category: 'social',
    publisher: 'Browser playbook',
    siteUrl: 'https://www.producthunt.com',
    when: 'Use when checking Product Hunt launches, researching competitors, or preparing a product launch.',
    body: `# Product Hunt & Launches

## Workflow
- Use \`web_fetch\` or your browser tab at https://www.producthunt.com to inspect top launches in relevant categories.
- Summarize standout launches in a \`links\` card with positioning notes, or a \`doc\` card comparing features and messaging.
`,
  },
  {
    slug: 'price-tracker-browser',
    name: 'Price & Availability Tracker',
    summary: 'Watch product prices, flights, rentals, tickets or restocks and alert on drops.',
    description:
      'Checks target URLs for price changes, restocks, or new listings. Pair with a routine Change Watcher for zero-token background monitoring.',
    category: 'life',
    publisher: 'Browser playbook',
    siteUrl: 'https://www.google.com/travel/flights',
    when: 'Use when tracking prices, flights, rentals, tickets, or product availability.',
    body: `# Price & Availability Tracker

## Workflow
- Read the target page with \`web_fetch\` first; use your browser tab only if prices require JavaScript rendering.
- Compare the current price or availability against your previous report or the user's target threshold in memory.
- If nothing crossed the threshold on a quiet routine, reply with \`[quiet]\`.
- When something notable happens, emit a \`metric\` card (current price as \`value\`, change as \`delta\`, \`trend: "down"\` for a drop) and a \`links\` card with the direct booking/buy URL.
`,
  },
]

function playbookMarkdown(seed: PlaybookSeed): string {
  const quote = (value: string) => JSON.stringify(value)
  return `---\nname: ${quote(seed.name)}\ndescription: ${quote(seed.when)}\n---\n\n${seed.body.trim()}\n`
}

export const PLAYBOOK_ENTRIES: readonly MarketplaceEntry[] = PLAYBOOKS.map((seed) => ({
  slug: seed.slug,
  kind: 'playbook',
  name: seed.name,
  summary: seed.summary,
  description: seed.description,
  category: seed.category,
  publisher: seed.publisher,
  homepage: seed.siteUrl,
  siteUrl: seed.siteUrl,
  signIn: 'browser',
  skillMd: playbookMarkdown(seed),
}))
