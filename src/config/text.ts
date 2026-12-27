import { z } from 'zod'

export const pagePath = z
  .string()
  .regex(/^\/(?![/\\])[^\s#\\]*$/, "must be a path on the app that starts with one '/'")

/** Safe as a folder name, and in a command. */
export const shortName = z
  .string()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
    "must be up to 64 letters, digits, '.', '_' or '-', and start with a letter or digit",
  )
