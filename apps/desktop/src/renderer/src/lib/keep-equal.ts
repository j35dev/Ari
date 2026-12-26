/**
 * `prev` when `next` says exactly the same, so a poll that found nothing new
 * re-renders nothing. Compares the whole value rather than chosen fields, so it
 * cannot miss a change; for plain data as it arrives over IPC.
 */
export function keepEqual<T>(prev: T, next: T): T {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next
}
