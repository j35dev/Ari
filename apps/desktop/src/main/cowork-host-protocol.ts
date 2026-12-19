/** Messages between Ari's main process and the hosted team server's utility process. */
export type CoworkHostToWorker =
  { type: 'start'; dataDir: string; ports: number[] } | { type: 'stop' }

export type CoworkHostToMain =
  | { type: 'ready'; port: number; serverId: string; signupToken: string }
  | { type: 'failed'; error: string }
