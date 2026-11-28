import { closeSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { safeStorage } from 'electron'

export function loginOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 255) return
  const url = URL.parse(value.trim())
  if (url?.protocol === 'https:' && !url.username && !url.password &&
      !url.port && url.pathname === '/' && !url.search && !url.hash) return url.origin
}

export class CredentialVault {
  private database?: DatabaseSync

  constructor(private readonly directory: string) {}

  private get db() {
    if (this.database) return this.database
    const file = join(this.directory, 'credential-vault.sqlite3')
    closeSync(openSync(file, 'a', 0o600))
    const db = new DatabaseSync(file)
    try {
      db.exec(`PRAGMA secure_delete = ON;
        CREATE TABLE IF NOT EXISTS passwords (origin TEXT PRIMARY KEY, ciphertext BLOB NOT NULL) STRICT`)
    } catch (error) {
      db.close()
      throw error
    }
    return this.database = db
  }

  get available() {
    return safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' ||
      ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(safeStorage.getSelectedStorageBackend()))
  }

  status() {
    return {
      available: this.available,
      origins: this.db.prepare('SELECT origin FROM passwords ORDER BY origin').all().map(row => String(row.origin)),
    }
  }

  save(origin: string, password: string) {
    if (!this.available) throw new Error('Unlock an OS keyring to save passwords.')
    const ciphertext = safeStorage.encryptString(JSON.stringify({ origin, password }))
    this.db.prepare(`INSERT INTO passwords (origin, ciphertext) VALUES (?, ?)
      ON CONFLICT(origin) DO UPDATE SET ciphertext = excluded.ciphertext`).run(origin, ciphertext)
  }

  remove(origin: string) {
    this.db.prepare('DELETE FROM passwords WHERE origin = ?').run(origin)
  }

  ciphertext(origin: string) {
    if (!this.available) return
    const row = this.db.prepare('SELECT ciphertext FROM passwords WHERE origin = ?').get(origin)
    if (row?.ciphertext instanceof Uint8Array) return Buffer.from(row.ciphertext)
  }

  approvedPassword(origin: string, approved: Buffer): string | null {
    if (!this.ciphertext(origin)?.equals(approved)) return null
    const record = JSON.parse(safeStorage.decryptString(approved))
    return record?.origin === origin && typeof record.password === 'string' ? record.password : null
  }
}
