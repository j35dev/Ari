import {
  Briefcase,
  Bug,
  Calendar,
  CalendarCheck,
  Clock,
  Drama,
  FilePen,
  Flame,
  FlaskConical,
  FolderOpen,
  GitPullRequest,
  Globe,
  Hash,
  ListOrdered,
  Mail,
  Megaphone,
  MessageCircle,
  Network,
  NotebookPen,
  PackageSearch,
  PenTool,
  Quote,
  Radar,
  Rocket,
  ScanSearch,
  ScrollText,
  Siren,
  Sun,
  Tag,
  Telescope,
  Users,
  Video,
  type LucideIcon,
} from 'lucide-react'
import {
  siAtlassian,
  siBrave,
  siCloudflare,
  siFigma,
  siGit,
  siGithub,
  siGitlab,
  siGooglechrome,
  siHuggingface,
  siLinear,
  siMongodb,
  siNeon,
  siNotion,
  siPerplexity,
  siPostgresql,
  siPosthog,
  siSentry,
  siStripe,
  siSupabase,
  siUpstash,
  siVercel,
} from 'simple-icons'
import type { ReactNode } from 'react'

/**
 * The icon of every marketplace entry, keyed by its name in lower case (an
 * installed server keeps the entry's name as its title, so the same key finds
 * it there). Makers' marks are drawn in the text colour, not their brand
 * colour: several are black and would vanish on a dark theme. An entry whose
 * maker has no mark in the set gets a glyph for what it does.
 */
const BRANDS: Record<string, { path: string }> = {
  github: siGithub,
  gitlab: siGitlab,
  sentry: siSentry,
  context7: siUpstash,
  git: siGit,
  linear: siLinear,
  notion: siNotion,
  'notion (integration token)': siNotion,
  atlassian: siAtlassian,
  supabase: siSupabase,
  neon: siNeon,
  postgres: siPostgresql,
  mongodb: siMongodb,
  posthog: siPosthog,
  'hugging face': siHuggingface,
  'chrome devtools': siGooglechrome,
  'brave search': siBrave,
  perplexity: siPerplexity,
  figma: siFigma,
  cloudflare: siCloudflare,
  'cloudflare docs': siCloudflare,
  vercel: siVercel,
  stripe: siStripe,
}

const GLYPHS: Record<string, LucideIcon> = {
  filesystem: FolderOpen,
  time: Clock,
  'knowledge graph memory': Network,
  fetch: Globe,
  playwright: Drama,
  exa: Telescope,
  tavily: Radar,
  firecrawl: Flame,
  'sequential thinking': ListOrdered,
  'code review': ScanSearch,
  'pull request summary': GitPullRequest,
  'release notes': Rocket,
  'changelog upkeep': ScrollText,
  'bug triage': Bug,
  'dependency audit': PackageSearch,
  'test writing': FlaskConical,
  'research with citations': Quote,
  linkedin: Briefcase,
  'x (twitter)': Megaphone,
  'microsoft teams': Video,
  gmail: Mail,
  'google calendar': Calendar,
  slack: Hash,
  'job boards & career pages': Briefcase,
  'reddit & communities': MessageCircle,
  'product hunt & launches': Rocket,
  'price & availability tracker': Tag,
  'social ghostwriter': PenTool,
  'product marketer': Megaphone,
  'career & job scout': Briefcase,
  'meeting scribe': Users,
  'morning briefing': Sun,
  'research analyst': Telescope,
  'price & change watcher': Tag,
  'pr reviewer': ScanSearch,
  'release hand': Rocket,
  'meeting notes': NotebookPen,
  'incident write-up': Siren,
  'docs editing': FilePen,
  'standup report': CalendarCheck,
}

/** The icon for a name, or null when it is not a marketplace entry. */
export function entryIcon(name: string, size: number): ReactNode {
  const key = name.trim().toLowerCase()
  const brand = BRANDS[key]
  if (brand !== undefined)
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden>
        <path d={brand.path} />
      </svg>
    )
  // Microsoft's four squares: the set carries no Microsoft mark.
  if (key === 'microsoft learn')
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden>
        <path d="M2 2h9.5v9.5H2zM12.5 2H22v9.5h-9.5zM2 12.5h9.5V22H2zM12.5 12.5H22V22h-9.5z" />
      </svg>
    )
  const Glyph = GLYPHS[key]
  return Glyph === undefined ? null : <Glyph size={size} strokeWidth={1.7} aria-hidden />
}
