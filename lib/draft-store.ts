import type { AnyDraft } from '@/components/DraftConfirmCard'

// In-memory store — survives within the same server process.
const DRAFT_STORE = new Map<string, AnyDraft>()

export function saveDraft(id: string, draft: AnyDraft) {
  DRAFT_STORE.set(id, draft)
}

export function getDraft(id: string): AnyDraft | undefined {
  return DRAFT_STORE.get(id)
}

export function deleteDraft(id: string) {
  DRAFT_STORE.delete(id)
}
