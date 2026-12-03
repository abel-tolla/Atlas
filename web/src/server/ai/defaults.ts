// The planning defaults the PRD gives (F-19) and the day window free-slot
// search uses when the user names none.
//
// shortcut: constants, because `user_preferences` does not exist yet (it
// belongs to the preferences epic). Read these from that table once it does.

/** Minutes of space between two items. */
export const BUFFER_MINUTES = 10
/** Longest stretch of work with no break, in minutes. */
export const MAX_CONTINUOUS_MINUTES = 180

/** The day window for free slots, `HH:MM` local. A slot never starts before or ends after it. */
export const DAY_START = '08:00'
export const DAY_END = '22:00'
