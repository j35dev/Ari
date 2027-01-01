import { access, mkdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { ControlFailure, type CreatedProject } from '@ari/contracts/agent-control'
import { isHiddenProjectId } from '@ari/contracts/helm'
import type { ProjectStore } from '@ari/engine/projects'
import { GitService } from '@ari/engine/git'
import {
  projectLabel,
  type ProjectCreationFailureDetails,
  type ProjectCreationProgress,
  type ProjectPlace,
} from '@ari/contracts/project'

export interface ProjectCreateDeps {
  projects: ProjectStore
  home: string
  userData: string
  /** Awaited at each boundary; throwing stops creation without retrying or cleanup. */
  onProgress?(progress: Readonly<ProjectCreationProgress>): Promise<void>
}

export function projectSlug(name: string): string {
  const slug =
    name
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .slice(0, 80)
      .replace(/^-+|-+$/g, '') || 'project'
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(slug) ? `project-${slug}` : slug
}

function pathKey(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

export function defaultProjectsFolder(
  projects: readonly { id: string; path: string }[],
  home: string,
): string {
  // The home folder itself may be a project. Its neighbours are other people's homes.
  const folders = projects.filter(
    (project) => !isHiddenProjectId(project.id) && !inside(resolve(home), resolve(project.path)),
  )
  const counts = new Map<string, { path: string; count: number }>()
  for (const project of folders) {
    const parent = dirname(resolve(project.path))
    const key = pathKey(parent)
    const previous = counts.get(key)
    if (previous) previous.count++
    else counts.set(key, { path: parent, count: 1 })
  }
  const majority = [...counts.values()].find((entry) => entry.count > folders.length / 2)
  return majority?.path ?? join(home, 'Projects')
}

/** Resolve through the nearest existing ancestor, including paths not yet created. */
async function physicalPath(path: string): Promise<string> {
  const absolute = resolve(path)
  try {
    return await realpath(absolute)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const parent = dirname(absolute)
    if (parent === absolute) return absolute
    return join(await physicalPath(parent), basename(absolute))
  }
}

function inside(path: string, root: string): boolean {
  const rel = relative(pathKey(root), pathKey(path))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function systemFolders(): string[] {
  if (process.platform === 'win32')
    return [
      process.env['SystemRoot'] ?? 'C:\\Windows',
      process.env['ProgramFiles'] ?? 'C:\\Program Files',
      process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
      process.env['ProgramData'] ?? 'C:\\ProgramData',
    ]
  return [
    '/bin',
    '/sbin',
    '/usr',
    '/etc',
    '/lib',
    '/lib64',
    '/dev',
    '/proc',
    '/sys',
    '/System',
    '/Library',
  ]
}

async function safePath(deps: ProjectCreateDeps, path: string): Promise<string> {
  if (!isAbsolute(path))
    throw new ControlFailure('invalid_request', 'Project path must be an absolute folder.')
  return checkPath(deps, await physicalPath(path))
}

export async function checkPath(deps: ProjectCreateDeps, folder: string): Promise<string> {
  if (folder.length > 32_767)
    throw new ControlFailure('invalid_request', 'Project path is too long.')
  const [home, userData, ...systems] = await Promise.all(
    [deps.home, deps.userData, ...systemFolders()].map(physicalPath),
  )
  if (
    pathKey(folder) === pathKey(parse(folder).root) ||
    pathKey(folder) === pathKey(home!) ||
    inside(folder, userData!) ||
    systems.some((system) => inside(folder, system)) ||
    (process.platform === 'win32' &&
      relative(parse(folder).root, folder)
        .split(sep)
        .some(
          (part) =>
            /[:<>"|?*]|[. ]$/.test(part) ||
            /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
        ))
  )
    throw new ControlFailure(
      'unsafe_project_path',
      'Choose a project folder outside system folders, your home folder itself and Ari’s data folder.',
    )
  return folder
}

async function makeFolder(folder: string): Promise<boolean> {
  await mkdir(dirname(folder), { recursive: true })
  try {
    await mkdir(folder)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    if (!(await stat(folder)).isDirectory())
      throw new ControlFailure('invalid_request', 'Project path must be a folder.')
    return false
  }
}

/** The folder a new project goes in, checked, and the plain name of its own folder. */
export async function choosePlace(
  deps: ProjectCreateDeps,
  input: { name: string; parent?: string },
): Promise<{ parent: string; slug: string }> {
  // The emoji is the project's icon, not part of its folder's name.
  const slug = projectSlug(projectLabel(input.name).label)
  if (input.parent !== undefined) {
    try {
      return { parent: dirname(await safePath(deps, join(input.parent, slug))), slug }
    } catch (error) {
      throw refusedFolder(input.parent, error)
    }
  }
  const parent = await physicalPath(defaultProjectsFolder(await deps.projects.load(), deps.home))
  try {
    await checkPath(deps, join(parent, slug))
    return { parent, slug }
  } catch (error) {
    if (!(error instanceof ControlFailure) || error.code !== 'unsafe_project_path') throw error
    return { parent: await physicalPath(join(deps.home, 'Projects')), slug }
  }
}

export const numbered = (slug: string, suffix: number): string =>
  suffix === 1 ? slug : `${slug}-${suffix}`

/** Where `createProject` would put a project of this name. Makes nothing. */
export async function placeProject(
  deps: ProjectCreateDeps,
  input: { name: string; parent?: string },
): Promise<ProjectPlace> {
  const { parent, slug } = await choosePlace(deps, input)
  for (let suffix = 1; ; suffix++) {
    const folder = numbered(slug, suffix)
    const path = join(parent, folder)
    const free = await access(path).then(
      () => false,
      () => true,
    )
    if (free) return { parent, path, folder, taken: suffix === 1 ? null : slug }
  }
}

/** Windows and macOS refuse a folder in several ways; people need one answer. */
function refusedFolder(parent: string, error: unknown): unknown {
  const code = (error as NodeJS.ErrnoException).code
  return ['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR'].includes(code ?? '')
    ? new ControlFailure(
        'invalid_request',
        `Ari is not allowed to save in ${parent}. Choose another location.`,
      )
    : error
}

export async function createProject(
  deps: ProjectCreateDeps,
  input: { name: string; path?: string; parent?: string },
): Promise<CreatedProject> {
  await deps.projects.load()
  let folder: string
  let created: boolean
  if (input.path !== undefined) {
    folder = await safePath(deps, input.path)
    created = await makeFolder(folder)
  } else {
    const { parent, slug } = await choosePlace(deps, input)
    for (let suffix = 1; ; suffix++) {
      folder = await checkPath(deps, join(parent, numbered(slug, suffix)))
      // mkdir is exclusive: simultaneous names cannot adopt one another's folder.
      try {
        await mkdir(dirname(folder), { recursive: true })
        await mkdir(folder)
        created = true
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw refusedFolder(parent, error)
      }
    }
  }
  // mkdir/adoption and the receipt write are not atomic. A process exit before
  // folder_ready is persisted can leave this folder without a durable identity.
  // Once recorded, later phases must never select another folder as a retry.
  const displayName = (name: string): string =>
    name
      .replace(/\p{Cc}/gu, ' ')
      .trim()
      .slice(0, 120) || 'Project'
  let progress: Readonly<ProjectCreationProgress> = Object.freeze({
    name: displayName(input.name),
    path: folder,
    created,
    phase: 'folder_ready',
  })
  let failureCode: ProjectCreationFailureDetails['failureCode'] = 'project_progress_failed'
  const report = async (phase: ProjectCreationProgress['phase'], registered?: CreatedProject) => {
    progress = Object.freeze({
      ...progress,
      phase,
      ...(registered
        ? {
            name: displayName(registered.name),
            path: registered.path,
            projectId: registered.projectId,
          }
        : {}),
    })
    failureCode = 'project_progress_failed'
    await deps.onProgress?.(progress)
    failureCode = phase === 'registering' ? 'project_registration_failed' : 'project_git_failed'
  }
  try {
    await report('folder_ready')
    if (created) {
      const git = new GitService()
      await report('repository_check')
      const existing = await git.isRepo(folder)
      // A computer without Git still gets its project; it only lacks a history.
      const noGit = !existing.ok && existing.error.code === 'git_missing'
      if (!existing.ok && !noGit) throw new Error('Project repository check failed.')
      if (existing.ok && !existing.value) {
        await report('git_init')
        const init = await git.runPlumbing(folder, ['init', '--template='])
        if (!init.ok) throw new Error('Project Git initialization failed.')
        // ManagedWorkspaces snapshots read HEAD before making an isolated worktree.
        await report('initial_commit')
        const commit = await git.runPlumbing(
          folder,
          [
            '-c',
            'core.hooksPath=',
            '-c',
            'commit.gpgsign=false',
            'commit',
            '--allow-empty',
            '-m',
            'Initial project',
          ],
          {
            ...process.env,
            GIT_AUTHOR_NAME: 'Ari',
            GIT_AUTHOR_EMAIL: 'ari@localhost',
            GIT_COMMITTER_NAME: 'Ari',
            GIT_COMMITTER_EMAIL: 'ari@localhost',
          },
        )
        if (!commit.ok) throw new Error('Project initial commit failed.')
      }
    }
    await report('registering')
    const project = await deps.projects.open(folder, input.name)
    const result = { projectId: project.id, name: project.name, path: project.path, created }
    await report('registered', result)
    return result
  } catch {
    throw new ControlFailure(
      'uncertain_outcome',
      'Project creation may have partially completed. Inspect the preserved folder before recovery.',
      { projectCreation: progress, failureCode } satisfies ProjectCreationFailureDetails,
    )
  }
}
