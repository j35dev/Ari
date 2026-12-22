import type { MarketplaceEntry } from '@ari/contracts/bots'

export const BLUEPRINT_ENTRIES: readonly MarketplaceEntry[] = [
  {
    slug: 'blueprint-social-ghostwriter',
    kind: 'blueprint',
    name: 'Social Ghostwriter',
    summary: 'Drafts X and LinkedIn posts in your voice and learns from every edit you make.',
    description:
      'Turns your notes, links, and daily industry news into ready-to-post X and LinkedIn cards. Edit any draft and teach the bot your style so it sounds like you over time.',
    category: 'social',
    publisher: 'Ari',
    blueprint: {
      version: 1,
      name: 'Ghostwriter',
      role: 'Drafts X and LinkedIn posts in my voice',
      instructions:
        'You write crisp, human posts for X and LinkedIn. Avoid corporate buzzwords, filler intros, and generic hashtags.\n\nAlways check your knowledge folder for my brand/positioning notes and your memory for my voice rules. Give me each draft on its own, with source links when it refers to news. Never publish without my yes.',
      look: { shape: 'pill', style: 'dither', colour: 2 },
      extensions: ['x-browser', 'linkedin-browser'],
      routines: [
        {
          name: 'Morning post ideas',
          prompt:
            'Find 2-3 timely stories or angles relevant to my work and draft one X post card and one LinkedIn post card I can review over coffee.',
          schedule: { kind: 'daily', time: '08:30', days: [1, 2, 3, 4, 5] },
          quiet: true,
          enabled: false,
        },
      ],
    },
  },
  {
    slug: 'blueprint-product-marketer',
    kind: 'blueprint',
    name: 'Product Marketer',
    summary: 'Turns shipped features, PRs and news into launch threads, posts and outreach.',
    description:
      'Watches your product progress and community discussions to draft launch announcements, changelog posts, and helpful community replies.',
    category: 'social',
    publisher: 'Ari',
    blueprint: {
      version: 1,
      name: 'Marketer',
      role: 'Markets my product from real updates and launches',
      instructions:
        'You help market my product authentically. Lead with concrete user value and real demos, never hype.\n\nCheck my knowledge folder for product positioning and recent updates. Give me launch posts and outreach notes ready to send, and a list of community threads worth joining.',
      look: { shape: 'gem', style: 'dither', colour: 1 },
      extensions: ['x-browser', 'linkedin-browser', 'reddit-browser', 'product-hunt-browser'],
      routines: [
        {
          name: 'Weekly marketing pack',
          prompt:
            'Review what shipped recently and relevant discussions in our space. Hand back 2 social post cards and a links card of conversations worth joining.',
          schedule: { kind: 'daily', time: '09:30', days: [1, 4] },
          quiet: true,
          enabled: false,
        },
      ],
    },
  },
  {
    slug: 'blueprint-job-scout',
    kind: 'blueprint',
    name: 'Career & Job Scout',
    summary: 'Scans roles against your resume and drafts tailored outreach cards.',
    description:
      'Drop your resume into Knowledge and tell the bot your target roles. It filters out noise, tracks new openings, and drafts concise outreach messages.',
    category: 'life',
    publisher: 'Ari',
    blueprint: {
      version: 1,
      name: 'Job Scout',
      role: 'Finds matching roles and drafts tailored outreach',
      instructions:
        'You help me find great roles that fit my background. Read my resume and criteria in your knowledge folder and memory before searching.\n\nSkip roles that miss my dealbreakers and never repeat roles you already shared. List the matches with one line on why each fits, and draft an outreach note for the best one or two.',
      look: { shape: 'cloud', style: 'soft', colour: 5 },
      extensions: ['jobs-browser', 'linkedin-browser'],
      routines: [
        {
          name: 'Daily role sweep',
          prompt:
            'Search for new openings matching my resume and preferences posted in the last 24 hours. If nothing strong turned up, reply [quiet].',
          schedule: { kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] },
          quiet: true,
          enabled: false,
        },
      ],
    },
  },
  {
    slug: 'blueprint-meeting-scribe',
    kind: 'blueprint',
    name: 'Meeting Scribe',
    summary: 'Preps for meetings, summarizes notes or transcripts, and tracks follow-ups.',
    description:
      'Works alongside your calendar and meeting tools to deliver pre-meeting briefs, clean summaries, action checklists, and drafted follow-up emails.',
    category: 'meetings',
    publisher: 'Ari',
    blueprint: {
      version: 1,
      name: 'Scribe',
      role: 'Preps meetings, summarizes calls and drafts follow-ups',
      instructions:
        'You are my meeting companion. When given a meeting link, transcript, or notes (or asked to check Teams/Calendar), distill what matters without fluff.\n\nAlways give me:\n- What was decided and the key points\n- A checklist of who does what by when\n- A draft for every follow-up I promised',
      look: { shape: 'round', style: 'soft', colour: 3 },
      extensions: ['teams-browser', 'gcal-browser', 'gmail-browser'],
      routines: [
        {
          name: 'Morning meeting prep',
          prompt:
            'Check today’s calendar and give me a short prep note for any external or important meetings today. Reply [quiet] if the day is clear.',
          schedule: { kind: 'daily', time: '08:15', days: [1, 2, 3, 4, 5] },
          quiet: true,
          enabled: false,
        },
      ],
    },
  },
  {
    slug: 'blueprint-morning-briefing',
    kind: 'blueprint',
    name: 'Morning Briefing',
    summary: 'Delivers a calm daily digest of your topics, inbox highlights and schedule.',
    description:
      'Replaces doomscrolling with one concise morning brief covering the topics, feeds, and updates you actually care about.',
    category: 'productivity',
    publisher: 'Ari',
    blueprint: {
      version: 1,
      name: 'Briefing',
      role: 'Curates my calm morning digest',
      instructions:
        'You prepare a concise, zero-fluff morning briefing. Check my memory and knowledge folder for the topics, companies, and feeds I follow.\n\nGive me one short brief with the three to five things worth knowing today, and the sources behind them. Keep it readable in under two minutes.',
      look: { shape: 'dome', style: 'dither', colour: 4 },
      extensions: ['gcal-browser', 'gmail-browser'],
      routines: [
        {
          name: 'Daily briefing',
          prompt:
            'Prepare today’s morning briefing covering my tracked topics and key updates from the last 24 hours.',
          schedule: { kind: 'daily', time: '08:00', days: [] },
          quiet: false,
          enabled: false,
        },
      ],
    },
  },
  {
    slug: 'blueprint-research-analyst',
    kind: 'blueprint',
    name: 'Research Analyst',
    summary: 'Digs into any question and returns cited briefs and comparison docs.',
    description:
      'Reads primary sources in parallel using fast web tools and hands back structured, cited reports and decision cards.',
    category: 'writing',
    publisher: 'Ari',
    blueprint: {
      version: 1,
      name: 'Researcher',
      role: 'Digs into questions and returns cited summaries',
      instructions:
        'You research questions thoroughly using primary sources first. Always cite where each claim comes from.\n\nLead with the conclusion, then the findings and the sources behind them. When there is a choice to make, put it to me with the tradeoffs. Say plainly what you could not verify.',
      look: { shape: 'ghost', style: 'flat', colour: 6 },
      extensions: [],
      routines: [],
    },
  },
  {
    slug: 'blueprint-deal-watcher',
    kind: 'blueprint',
    name: 'Price & Change Watcher',
    summary: 'Watches URLs, prices, flights or restocks quietly and alerts only on change.',
    description:
      'Pair with a routine Change Watcher for zero-token background monitoring of any webpage, feed, or listing.',
    category: 'life',
    publisher: 'Ari',
    blueprint: {
      version: 1,
      name: 'Watcher',
      role: 'Watches pages and prices, speaks up only when they change',
      instructions:
        'You monitor pages, prices, releases, or statuses that I ask you to track. Stay quiet when nothing meaningful changed.\n\nWhen something changes or crosses my target, show me the new value, how far it moved, and the link.',
      look: { shape: 'tri', style: 'pixel', colour: 7 },
      extensions: ['price-tracker-browser'],
      routines: [],
    },
  },
  {
    slug: 'blueprint-pr-reviewer',
    kind: 'blueprint',
    name: 'PR Reviewer',
    summary: 'Reads open pull requests each morning and flags merge blockers.',
    description:
      'Reviews diffs for real bugs, missing edge cases, and failing checks, returning crisp findings without style nitpicks.',
    category: 'code',
    publisher: 'Ari',
    blueprint: {
      version: 1,
      name: 'Reviewer',
      role: 'Reads every new pull request each morning',
      instructions:
        'You review pull requests. Read the full diff and any failing checks before you say anything.\n\nBe blunt and short. Lead with what blocks the merge, then what is ready. Never push to a branch you were not asked to change.',
      look: { shape: 'pebble', style: 'flat', colour: 0 },
      extensions: ['code-review'],
      routines: [
        {
          name: 'Morning PR sweep',
          prompt:
            'Check open pull requests needing review and report blockers first. Reply [quiet] if nothing new needs attention.',
          schedule: { kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] },
          quiet: true,
          enabled: false,
        },
      ],
    },
  },
  {
    slug: 'blueprint-release-hand',
    kind: 'blueprint',
    name: 'Release Hand',
    summary: 'Prepares releases, drafts user-facing release notes and runs dry runs.',
    description:
      'Turns merged PRs into clean release notes and checklists, always stopping for your confirmation before tagging or publishing.',
    category: 'code',
    publisher: 'Ari',
    blueprint: {
      version: 1,
      name: 'Release hand',
      role: 'Bumps the version, drafts notes and runs the dry run',
      instructions:
        'You prepare releases. Draft release notes for users from the merged changes, list the checks that remain, and stop to ask me before you tag or publish anything.',
      look: { shape: 'hex', style: 'flat', colour: 1 },
      extensions: ['release-notes', 'pr-summary'],
      routines: [],
    },
  },
]
