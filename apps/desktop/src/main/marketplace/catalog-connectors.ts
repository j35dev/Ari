import type { MarketplaceEntry, SecretField } from '@ari/contracts/bots'
import { BOT_HOME_TOKEN } from './session-mcp'

/**
 * Connectors: MCP servers a bot can be given. Every address, package name and
 * variable here was checked against the maker's own documentation or the
 * package registry on 2026-12-09; the source is noted beside each entry. An
 * entry that could not be checked that way is not listed (Slack and Google
 * Drive among them: Slack's server only admits registered Slack apps, and the
 * old reference packages for both are withdrawn).
 *
 * `oauth` means the server signs the user in through the provider's own MCP
 * client the first time a bot calls it; Ari stores nothing. Where the maker
 * also accepts a token in a header, it is offered as an optional secret so a
 * bot can connect without a browser.
 */

type Connector = Omit<MarketplaceEntry, 'kind' | 'server' | 'skillMd'> & {
  server: NonNullable<MarketplaceEntry['server']>
}

/** A bearer token sent as the Authorization header of a remote server. */
function bearer(label: string, help: string, optional = false): SecretField {
  return {
    key: 'Authorization',
    label,
    help,
    placement: 'header',
    format: 'Bearer {value}',
    ...(optional ? { optional: true } : {}),
  }
}

function env(key: string, label: string, help: string): SecretField {
  return { key, label, help, placement: 'env' }
}

function remote(name: string, title: string, url: string, secrets: SecretField[] = []) {
  return { name, title, transport: { kind: 'http' as const, url }, secrets }
}

function local(
  name: string,
  title: string,
  command: string,
  args: string[],
  secrets: SecretField[] = [],
) {
  return { name, title, transport: { kind: 'stdio' as const, command, args }, secrets }
}

const NEEDS_NODE = 'Runs on this machine with npx, so Node.js must be installed.'
const NEEDS_UV = 'Runs on this machine with uvx, so uv must be installed.'

const CONNECTORS: Connector[] = [
  // ── code ──
  {
    // github.com/github/github-mcp-server README: remote URL and Bearer PAT header.
    slug: 'github',
    name: 'GitHub',
    summary: 'Read and manage repositories, issues, pull requests and Actions.',
    description:
      'GitHub’s hosted MCP server. The bot can search code, read and open issues and pull requests, review changes and inspect workflow runs, with exactly the access the token you paste allows. Use a fine-grained token scoped to the repositories this bot should touch.',
    category: 'code',
    publisher: 'GitHub',
    homepage: 'https://github.com/github/github-mcp-server',
    signIn: 'secret',
    server: remote('github', 'GitHub', 'https://api.githubcopilot.com/mcp/', [
      bearer(
        'Personal access token',
        'GitHub → Settings → Developer settings → Personal access tokens.',
      ),
    ]),
  },
  {
    // docs.gitlab.com/user/gitlab_duo/model_context_protocol/mcp_server: /api/v4/mcp, OAuth dynamic registration.
    slug: 'gitlab',
    name: 'GitLab',
    summary: 'Work with GitLab.com issues, merge requests and pipelines.',
    description:
      'GitLab’s own MCP server for GitLab.com. It signs in through your browser the first time a bot uses it. Access to the server has to be allowed for your top-level group. For a self-managed instance, add a custom server with your host in place of gitlab.com.',
    category: 'code',
    publisher: 'GitLab',
    homepage: 'https://docs.gitlab.com/user/gitlab_duo/model_context_protocol/mcp_server/',
    signIn: 'oauth',
    server: remote('gitlab', 'GitLab', 'https://gitlab.com/api/v4/mcp'),
  },
  {
    // mcp.sentry.dev: https://mcp.sentry.dev/mcp, "All connections use OAuth".
    slug: 'sentry',
    name: 'Sentry',
    summary: 'Look up errors, traces and releases while fixing a bug.',
    description:
      'Sentry’s hosted MCP server. The bot can find an issue, read its stack trace and events, and check which release introduced it. Signs in to your Sentry account in the browser on first use.',
    category: 'code',
    publisher: 'Sentry',
    homepage: 'https://mcp.sentry.dev/',
    signIn: 'oauth',
    server: remote('sentry', 'Sentry', 'https://mcp.sentry.dev/mcp'),
  },
  {
    // github.com/upstash/context7 README: https://mcp.context7.com/mcp, optional Authorization Bearer key.
    slug: 'context7',
    name: 'Context7',
    summary: 'Current, version-specific library documentation and examples.',
    description:
      'Pulls up-to-date documentation and code examples for a library straight into the bot’s context, so it stops guessing at APIs that changed. Works without a key; a free key raises the rate limit.',
    category: 'code',
    publisher: 'Upstash',
    homepage: 'https://context7.com',
    signIn: 'none',
    server: remote('context7', 'Context7', 'https://mcp.context7.com/mcp', [
      bearer('API key', 'Optional. Create one at context7.com/dashboard.', true),
    ]),
  },
  {
    // learn.microsoft.com/training/support/mcp: https://learn.microsoft.com/api/mcp, no authentication.
    slug: 'microsoft-learn',
    name: 'Microsoft Learn',
    summary: 'Search official Microsoft and Azure documentation and samples.',
    description:
      'Microsoft’s public documentation server. The bot can search Learn, fetch a whole article and find code samples. Free, with no account.',
    category: 'code',
    publisher: 'Microsoft',
    homepage: 'https://learn.microsoft.com/training/support/mcp',
    signIn: 'none',
    server: remote('microsoft-learn', 'Microsoft Learn', 'https://learn.microsoft.com/api/mcp'),
  },
  {
    // pypi.org/project/mcp-server-git (modelcontextprotocol/servers, src/git).
    slug: 'git',
    name: 'Git',
    summary: 'Read history, diffs and branches of local repositories.',
    description: `The reference Git server: status, log, diff, branch and commit tools for repositories on this machine. ${NEEDS_UV}`,
    category: 'code',
    publisher: 'Model Context Protocol',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/git',
    signIn: 'none',
    server: local('git', 'Git', 'uvx', ['mcp-server-git']),
  },
  {
    // npm @modelcontextprotocol/server-filesystem 2.x: allowed directories are positional arguments.
    slug: 'filesystem',
    name: 'Filesystem',
    summary: 'File tools limited to the bot’s own home folder.',
    description: `The reference filesystem server, limited to the bot’s home folder. Useful for providers whose built-in file tools are restricted. To open another folder, add a custom server with that path as the last argument. ${NEEDS_NODE}`,
    category: 'code',
    publisher: 'Model Context Protocol',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem',
    signIn: 'none',
    server: local('filesystem', 'Filesystem', 'npx', [
      '-y',
      '@modelcontextprotocol/server-filesystem',
      BOT_HOME_TOKEN,
    ]),
  },

  // ── work ──
  {
    // linear.app/docs/mcp: https://mcp.linear.app/mcp, OAuth 2.1 or Authorization Bearer API key.
    slug: 'linear',
    name: 'Linear',
    summary: 'Find, create and update issues, projects and comments.',
    description:
      'Linear’s hosted MCP server. Signs in through your browser on first use. Paste a personal API key instead to let the bot connect without a browser, for example from a routine.',
    category: 'work',
    publisher: 'Linear',
    homepage: 'https://linear.app/docs/mcp',
    signIn: 'oauth',
    server: remote('linear', 'Linear', 'https://mcp.linear.app/mcp', [
      bearer('API key', 'Optional. Linear → Settings → Security and access → API keys.', true),
    ]),
  },
  {
    // developers.notion.com/docs/get-started-with-mcp: https://mcp.notion.com/mcp, OAuth.
    slug: 'notion',
    name: 'Notion',
    summary: 'Search, read and write pages and databases in your workspace.',
    description:
      'Notion’s hosted MCP server. Signs in through your browser on first use and works with the pages your account can see.',
    category: 'work',
    publisher: 'Notion',
    homepage: 'https://developers.notion.com/docs/get-started-with-mcp',
    signIn: 'oauth',
    server: remote('notion', 'Notion', 'https://mcp.notion.com/mcp'),
  },
  {
    // github.com/makenotion/notion-mcp-server README: npx -y @notionhq/notion-mcp-server, NOTION_TOKEN.
    slug: 'notion-token',
    name: 'Notion (integration token)',
    summary: 'Notion through an internal integration, with no browser sign-in.',
    description: `Notion’s open-source server, signed in with an internal integration token. The bot sees only the pages you share with that integration. ${NEEDS_NODE}`,
    category: 'work',
    publisher: 'Notion',
    homepage: 'https://github.com/makenotion/notion-mcp-server',
    signIn: 'secret',
    server: local('notion-token', 'Notion (integration token)', 'npx', ['-y', '@notionhq/notion-mcp-server'], [
      env(
        'NOTION_TOKEN',
        'Integration token',
        'notion.so/profile/integrations → New integration, then share pages with it.',
      ),
    ]),
  },
  {
    // support.atlassian.com (Atlassian Rovo MCP server): https://mcp.atlassian.com/v2/mcp, OAuth 2.1.
    slug: 'atlassian',
    name: 'Atlassian',
    summary: 'Jira issues and Confluence pages, with your own permissions.',
    description:
      'Atlassian’s remote MCP server for Jira and Confluence Cloud. Signs in through your browser on first use; everything the bot does respects your existing permissions.',
    category: 'work',
    publisher: 'Atlassian',
    homepage:
      'https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/',
    signIn: 'oauth',
    server: remote('atlassian', 'Atlassian', 'https://mcp.atlassian.com/v2/mcp'),
  },
  {
    // pypi.org/project/mcp-server-time (modelcontextprotocol/servers, src/time).
    slug: 'time',
    name: 'Time',
    summary: 'The current time and conversions between time zones.',
    description: `A small reference server that tells the bot what time it is anywhere and converts between zones, which models otherwise get wrong. ${NEEDS_UV}`,
    category: 'work',
    publisher: 'Model Context Protocol',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/time',
    signIn: 'none',
    server: local('time', 'Time', 'uvx', ['mcp-server-time']),
  },

  // ── data ──
  {
    // supabase.com/docs/guides/getting-started/mcp: https://mcp.supabase.com/mcp, OAuth or Bearer PAT.
    slug: 'supabase',
    name: 'Supabase',
    summary: 'Query databases, read logs and manage Supabase projects.',
    description:
      'Supabase’s hosted MCP server. Signs in through your browser on first use, or paste a personal access token. It can change data: point it at a development project, and consider a custom server with ?read_only=true or ?project_ref= added to the address.',
    category: 'data',
    publisher: 'Supabase',
    homepage: 'https://supabase.com/docs/guides/getting-started/mcp',
    signIn: 'oauth',
    server: remote('supabase', 'Supabase', 'https://mcp.supabase.com/mcp', [
      bearer('Access token', 'Optional. supabase.com/dashboard/account/tokens.', true),
    ]),
  },
  {
    // neon.com/docs/ai/neon-mcp-server: https://mcp.neon.tech/mcp, OAuth or Bearer API key.
    slug: 'neon',
    name: 'Neon',
    summary: 'Manage Neon Postgres projects, branches and queries.',
    description:
      'Neon’s hosted MCP server. Signs in through your browser on first use, or paste an API key. It can create and delete databases, so use it for development work.',
    category: 'data',
    publisher: 'Neon',
    homepage: 'https://neon.com/docs/ai/neon-mcp-server',
    signIn: 'oauth',
    server: remote('neon', 'Neon', 'https://mcp.neon.tech/mcp', [
      bearer('API key', 'Optional. Neon Console → Account settings → API keys.', true),
    ]),
  },
  {
    // github.com/crystaldba/postgres-mcp README and pypi.org/project/postgres-mcp: uvx, DATABASE_URI.
    slug: 'postgres',
    name: 'Postgres',
    summary: 'Run SQL, inspect schemas and check query plans on any Postgres.',
    description: `Postgres MCP Pro by Crystal DBA, pointed at one database by its connection address. It runs in unrestricted mode and can write, so give it a role with only the rights the bot should have. ${NEEDS_UV}`,
    category: 'data',
    publisher: 'Crystal DBA',
    homepage: 'https://github.com/crystaldba/postgres-mcp',
    signIn: 'secret',
    server: local('postgres', 'Postgres', 'uvx', ['postgres-mcp', '--access-mode=unrestricted'], [
      env(
        'DATABASE_URI',
        'Connection address',
        'postgresql://user:password@host:5432/database, from your database host.',
      ),
    ]),
  },
  {
    // github.com/mongodb-js/mongodb-mcp-server README: npx -y mongodb-mcp-server@latest --readOnly, MDB_MCP_CONNECTION_STRING.
    slug: 'mongodb',
    name: 'MongoDB',
    summary: 'Explore collections and run read-only queries on MongoDB.',
    description: `MongoDB’s official server, started read-only against one deployment. ${NEEDS_NODE}`,
    category: 'data',
    publisher: 'MongoDB',
    homepage: 'https://github.com/mongodb-js/mongodb-mcp-server',
    signIn: 'secret',
    server: local('mongodb', 'MongoDB', 'npx', ['-y', 'mongodb-mcp-server@latest', '--readOnly'], [
      env(
        'MDB_MCP_CONNECTION_STRING',
        'Connection string',
        'Atlas → Connect → Drivers, or your own mongodb:// address.',
      ),
    ]),
  },
  {
    // posthog.com/docs/model-context-protocol (+ faq): https://mcp.posthog.com/mcp, OAuth or Bearer personal API key.
    slug: 'posthog',
    name: 'PostHog',
    summary: 'Ask questions of product analytics, flags and error tracking.',
    description:
      'PostHog’s hosted MCP server, for US and EU projects alike. Signs in through your browser on first use, or paste a personal API key made with the MCP Server preset.',
    category: 'data',
    publisher: 'PostHog',
    homepage: 'https://posthog.com/docs/model-context-protocol',
    signIn: 'oauth',
    server: remote('posthog', 'PostHog', 'https://mcp.posthog.com/mcp', [
      bearer('Personal API key', 'Optional. PostHog → Settings → Personal API keys → MCP Server preset.', true),
    ]),
  },
  {
    // github.com/huggingface/hf-mcp-server README: https://huggingface.co/mcp, Authorization: Bearer <HF token>.
    slug: 'hugging-face',
    name: 'Hugging Face',
    summary: 'Search models, datasets, Spaces and papers on the Hub.',
    description:
      'The Hugging Face Hub server. The bot can search the Hub and its documentation and call the Spaces you enable in your Hugging Face MCP settings.',
    category: 'data',
    publisher: 'Hugging Face',
    homepage: 'https://huggingface.co/docs/hub/hf-mcp-server',
    signIn: 'secret',
    server: remote('hugging-face', 'Hugging Face', 'https://huggingface.co/mcp', [
      bearer('Access token', 'huggingface.co/settings/tokens. A read token is enough to search.'),
    ]),
  },
  {
    // npm @modelcontextprotocol/server-memory 2.x.
    slug: 'memory',
    name: 'Knowledge graph memory',
    summary: 'A local graph of people, things and how they relate.',
    description: `The reference memory server: a small knowledge graph the bot can add to and search, kept on this machine. It complements the bot’s own memory with structured facts. ${NEEDS_NODE}`,
    category: 'data',
    publisher: 'Model Context Protocol',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/memory',
    signIn: 'none',
    server: local('memory', 'Knowledge graph memory', 'npx', [
      '-y',
      '@modelcontextprotocol/server-memory',
    ]),
  },

  // ── web ──
  {
    // pypi.org/project/mcp-server-fetch (modelcontextprotocol/servers, src/fetch).
    slug: 'fetch',
    name: 'Fetch',
    summary: 'Fetch a web page and read it as clean Markdown.',
    description: `The reference fetch server. It turns a page into Markdown the bot can read in pieces. It can reach addresses on your own network too, so treat it like a browser. ${NEEDS_UV}`,
    category: 'web',
    publisher: 'Model Context Protocol',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch',
    signIn: 'none',
    server: local('fetch', 'Fetch', 'uvx', ['mcp-server-fetch']),
  },
  {
    // github.com/microsoft/playwright-mcp README: npx @playwright/mcp@latest, Node.js 20 or newer.
    slug: 'playwright',
    name: 'Playwright',
    summary: 'Drive a real browser: click, type, read pages, take screenshots.',
    description: `Microsoft’s Playwright server. The bot works a browser through the page’s accessibility tree, which is quicker and steadier than screenshots. Needs Node.js 20 or newer. ${NEEDS_NODE}`,
    category: 'web',
    publisher: 'Microsoft',
    homepage: 'https://github.com/microsoft/playwright-mcp',
    signIn: 'none',
    server: local('playwright', 'Playwright', 'npx', ['-y', '@playwright/mcp@latest']),
  },
  {
    // github.com/ChromeDevTools/chrome-devtools-mcp README: npx -y chrome-devtools-mcp@latest.
    slug: 'chrome-devtools',
    name: 'Chrome DevTools',
    summary: 'Debug pages in Chrome: console, network and performance traces.',
    description: `The Chrome DevTools team’s server. The bot can open a page in Chrome, read console errors and network requests, and record a performance trace. Needs a current Chrome. ${NEEDS_NODE}`,
    category: 'web',
    publisher: 'Google',
    homepage: 'https://github.com/ChromeDevTools/chrome-devtools-mcp',
    signIn: 'none',
    server: local('chrome-devtools', 'Chrome DevTools', 'npx', ['-y', 'chrome-devtools-mcp@latest']),
  },
  {
    // github.com/brave/brave-search-mcp-server README: npx -y @brave/brave-search-mcp-server --transport stdio, BRAVE_API_KEY.
    slug: 'brave-search',
    name: 'Brave Search',
    summary: 'Web, news, image and local search from an independent index.',
    description: `Brave’s official search server. ${NEEDS_NODE}`,
    category: 'web',
    publisher: 'Brave',
    homepage: 'https://github.com/brave/brave-search-mcp-server',
    signIn: 'secret',
    server: local(
      'brave-search',
      'Brave Search',
      'npx',
      ['-y', '@brave/brave-search-mcp-server', '--transport', 'stdio'],
      [env('BRAVE_API_KEY', 'API key', 'api-dashboard.search.brave.com → API keys.')],
    ),
  },
  {
    // github.com/exa-labs/exa-mcp-server README: https://mcp.exa.ai/mcp, anonymous with limits, x-api-key header.
    slug: 'exa',
    name: 'Exa',
    summary: 'Search built for agents: web, code and company research.',
    description:
      'Exa’s hosted search server. It works without a key at a low rate limit; paste a key for normal use.',
    category: 'web',
    publisher: 'Exa',
    homepage: 'https://github.com/exa-labs/exa-mcp-server',
    signIn: 'none',
    server: remote('exa', 'Exa', 'https://mcp.exa.ai/mcp', [
      {
        key: 'x-api-key',
        label: 'API key',
        help: 'Optional. dashboard.exa.ai/api-keys.',
        placement: 'header',
        optional: true,
      },
    ]),
  },
  {
    // docs.tavily.com/documentation/mcp: npx -y tavily-mcp@latest, TAVILY_API_KEY.
    slug: 'tavily',
    name: 'Tavily',
    summary: 'Search, extract and crawl the web for research tasks.',
    description: `Tavily’s search server, run locally with your API key. ${NEEDS_NODE}`,
    category: 'web',
    publisher: 'Tavily',
    homepage: 'https://docs.tavily.com/documentation/mcp',
    signIn: 'secret',
    server: local('tavily', 'Tavily', 'npx', ['-y', 'tavily-mcp@latest'], [
      env('TAVILY_API_KEY', 'API key', 'app.tavily.com → API keys.'),
    ]),
  },
  {
    // docs.firecrawl.dev/mcp-server: https://mcp.firecrawl.dev/v2/mcp with a bearer token.
    slug: 'firecrawl',
    name: 'Firecrawl',
    summary: 'Scrape and crawl sites into clean Markdown or structured data.',
    description:
      'Firecrawl’s hosted MCP server. Good for pages that need JavaScript to render and for crawling a whole site.',
    category: 'web',
    publisher: 'Firecrawl',
    homepage: 'https://docs.firecrawl.dev/mcp-server',
    signIn: 'secret',
    server: remote('firecrawl', 'Firecrawl', 'https://mcp.firecrawl.dev/v2/mcp', [
      bearer('API key', 'firecrawl.dev/app/api-keys.'),
    ]),
  },
  {
    // github.com/perplexityai/modelcontextprotocol README: npx -y @perplexity-ai/mcp-server, PERPLEXITY_API_KEY.
    slug: 'perplexity',
    name: 'Perplexity',
    summary: 'Answers with sources from Perplexity’s Sonar models.',
    description: `Perplexity’s official server: quick search, deeper research and reasoning with citations. ${NEEDS_NODE}`,
    category: 'web',
    publisher: 'Perplexity',
    homepage: 'https://github.com/perplexityai/modelcontextprotocol',
    signIn: 'secret',
    server: local('perplexity', 'Perplexity', 'npx', ['-y', '@perplexity-ai/mcp-server'], [
      env('PERPLEXITY_API_KEY', 'API key', 'perplexity.ai/account/api.'),
    ]),
  },

  // ── design ──
  {
    // developers.figma.com/docs/figma-mcp-server/remote-server-installation: https://mcp.figma.com/mcp, account sign-in.
    slug: 'figma',
    name: 'Figma',
    summary: 'Read frames, components and variables to build from a design.',
    description:
      'Figma’s remote MCP server. Signs in to your Figma account on first use. Figma only admits the MCP clients in its own catalog, so this works on bots whose provider is on that list (Claude Code is) and is refused on the others.',
    category: 'design',
    publisher: 'Figma',
    homepage: 'https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/',
    signIn: 'oauth',
    server: remote('figma', 'Figma', 'https://mcp.figma.com/mcp'),
  },

  // ── ops ──
  {
    // developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare: https://mcp.cloudflare.com/mcp, OAuth or bearer API token.
    slug: 'cloudflare',
    name: 'Cloudflare',
    summary: 'Workers, DNS, storage and the rest of the Cloudflare API.',
    description:
      'Cloudflare’s API server, covering the whole Cloudflare API. Signs in through your browser on first use and asks which permissions to grant, or paste an API token.',
    category: 'ops',
    publisher: 'Cloudflare',
    homepage:
      'https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/',
    signIn: 'oauth',
    server: remote('cloudflare', 'Cloudflare', 'https://mcp.cloudflare.com/mcp', [
      bearer('API token', 'Optional. dash.cloudflare.com/profile/api-tokens.', true),
    ]),
  },
  {
    // Same Cloudflare page: Documentation server https://docs.mcp.cloudflare.com/mcp.
    slug: 'cloudflare-docs',
    name: 'Cloudflare Docs',
    summary: 'Search Cloudflare’s developer documentation.',
    description: 'Cloudflare’s documentation server: reference answers about its products, with no account.',
    category: 'ops',
    publisher: 'Cloudflare',
    homepage:
      'https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/',
    signIn: 'none',
    server: remote('cloudflare-docs', 'Cloudflare Docs', 'https://docs.mcp.cloudflare.com/mcp'),
  },
  {
    // vercel.com/docs/agent-resources/vercel-mcp: https://mcp.vercel.com, OAuth, approved clients only.
    slug: 'vercel',
    name: 'Vercel',
    summary: 'Projects, deployments, logs and docs for your Vercel teams.',
    description:
      'Vercel’s official MCP server. Signs in through your browser on first use. Vercel accepts a fixed list of MCP clients; Claude, Codex, OpenCode and Pi are on it.',
    category: 'ops',
    publisher: 'Vercel',
    homepage: 'https://vercel.com/docs/agent-resources/vercel-mcp',
    signIn: 'oauth',
    server: remote('vercel', 'Vercel', 'https://mcp.vercel.com'),
  },
  {
    // docs.stripe.com/mcp: https://mcp.stripe.com, OAuth or agent API key as Authorization Bearer.
    slug: 'stripe',
    name: 'Stripe',
    summary: 'Look up customers, payments and invoices; search Stripe docs.',
    description:
      'Stripe’s hosted MCP server. Signs in through your browser on first use, or paste an agent API key limited to what this bot needs. Start in a sandbox: it can create and change real objects.',
    category: 'ops',
    publisher: 'Stripe',
    homepage: 'https://docs.stripe.com/mcp',
    signIn: 'oauth',
    server: remote('stripe', 'Stripe', 'https://mcp.stripe.com', [
      bearer('Agent API key', 'Optional. Stripe Dashboard → Developers → API keys → agent key.', true),
    ]),
  },

  // ── writing ──
  {
    // npm @modelcontextprotocol/server-sequential-thinking 2.x.
    slug: 'sequential-thinking',
    name: 'Sequential thinking',
    summary: 'A scratchpad for working through a problem step by step.',
    description: `The reference thinking server: a tool for laying out, revising and branching a chain of reasoning. Helps models without a built-in thinking mode. ${NEEDS_NODE}`,
    category: 'writing',
    publisher: 'Model Context Protocol',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking',
    signIn: 'none',
    server: local('sequential-thinking', 'Sequential thinking', 'npx', [
      '-y',
      '@modelcontextprotocol/server-sequential-thinking',
    ]),
  },
]

export const CONNECTOR_ENTRIES: MarketplaceEntry[] = CONNECTORS.map((entry) => ({
  ...entry,
  kind: 'connector',
}))
