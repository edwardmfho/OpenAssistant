export function log(level: 'info' | 'warn' | 'error', event: string, fields = {}) {
  console.error(JSON.stringify({ ...fields, timestamp: new Date().toISOString(), level, event }))
}
