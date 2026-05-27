/**
 * deleted-pages-store.ts
 * Tracks recently soft-deleted (archived) Notion pages so they can be
 * restored by an "undo" chat command within 24 hours.
 *
 * File-backed so it survives server hot-reloads (unlike the in-memory draft store).
 */

import fs from 'fs'
import path from 'path'

export interface DeletedPage {
  page_id: string
  title: string
  url?: string
  deleted_at: string   // ISO timestamp
}

const STORE_FILE = path.join(process.cwd(), 'memory', 'deleted_pages.json')
const TTL_MS = 24 * 60 * 60 * 1000   // 24 hours

function readStore(): DeletedPage[] {
  try {
    if (!fs.existsSync(STORE_FILE)) return []
    return JSON.parse(fs.readFileSync(STORE_FILE, 'utf-8')) as DeletedPage[]
  } catch { return [] }
}

function writeStore(pages: DeletedPage[]) {
  try {
    fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true })
    fs.writeFileSync(STORE_FILE, JSON.stringify(pages, null, 2))
  } catch { /* ignore write errors */ }
}

export function recordDeletedPage(page: Omit<DeletedPage, 'deleted_at'>) {
  const store = readStore().filter(
    p => Date.now() - new Date(p.deleted_at).getTime() < TTL_MS
  )
  // Keep only the last 20 deleted pages
  store.unshift({ ...page, deleted_at: new Date().toISOString() })
  writeStore(store.slice(0, 20))
}

export function getLastDeletedPage(): DeletedPage | null {
  const store = readStore()
  const recent = store.filter(
    p => Date.now() - new Date(p.deleted_at).getTime() < TTL_MS
  )
  return recent[0] ?? null
}

export function clearDeletedPage(page_id: string) {
  const store = readStore().filter(p => p.page_id !== page_id)
  writeStore(store)
}

export function getAllDeletedPages(): DeletedPage[] {
  return readStore().filter(
    p => Date.now() - new Date(p.deleted_at).getTime() < TTL_MS
  )
}
