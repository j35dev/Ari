import { z } from 'zod'

/**
 * The person using this Ari: a name and a picture, kept on this machine. Teams
 * get a copy, so teammates see the same face everywhere.
 */
export const PROFILE_NAME_MAX = 60
/** Pictures are cropped square and shrunk before they are saved, so this is plenty. */
export const PROFILE_PICTURE_MAX = 64 * 1024
/** Days the activity chart covers: a full year of weeks. */
export const PROFILE_ACTIVITY_DAYS = 371

export const profilePictureTypeSchema = z.enum(['image/png', 'image/jpeg', 'image/webp'])
export type ProfilePictureType = z.infer<typeof profilePictureTypeSchema>

export interface ProfileView {
  /** Empty until the person picks one. */
  name: string
  picture: { sha256: string; dataUrl: string } | null
  /** Teams this profile is shown in. */
  teams: number
}

/** One day on this machine. `date` is YYYY-MM-DD in local time. */
export interface ProfileActivityDay {
  date: string
  /** Messages the person sent to agents. */
  prompts: number
  /** Sessions they started. */
  sessions: number
  /** What they wrote in team threads. */
  team: number
}

export const profileRpcParams = {
  'profile.get': z.undefined(),
  'profile.save': z.object({ name: z.string().trim().max(PROFILE_NAME_MAX) }),
  'profile.picture.set': z.object({
    dataBase64: z
      .string()
      .min(1)
      .max(Math.ceil(PROFILE_PICTURE_MAX / 3) * 4),
  }),
  'profile.picture.clear': z.undefined(),
  'profile.activity': z.undefined(),
} as const

export interface ProfileRpcResults {
  'profile.get': ProfileView
  'profile.save': ProfileView
  'profile.picture.set': ProfileView
  'profile.picture.clear': ProfileView
  'profile.activity': ProfileActivityDay[]
}
