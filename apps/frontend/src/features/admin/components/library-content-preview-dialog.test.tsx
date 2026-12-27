// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LibraryContentPreviewButton } from './library-content-preview-dialog'

const requests = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), stop: vi.fn() }))
vi.mock('@/lib/request', () => ({ get: requests.get, post: requests.post }))
vi.mock('@/lib/request-feedback', () => ({ showRequestError: vi.fn() }))
vi.mock('@/hooks/use-cached-audio', () => ({ useCachedAudio: () => ({ stop: requests.stop }) }))
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))
vi.mock('@/providers/auth-provider', () => ({ useAuth: () => ({ session: { user: { id: 'admin', role: 'admin' } } }) }))
vi.mock('@/providers/auth-session', () => ({ getCurrentSessionSnapshot: () => ({ user: { id: 'admin' } }) }))
vi.mock('@/features/practice/components/insight-practice-button', () => ({ InsightPracticeButton: () => null }))
vi.mock('@/features/expression/components/save-to-notebook-drawer', () => ({ SaveToNotebookDrawer: () => null }))
vi.mock('@/features/feedback/components/content-issue-dialog', () => ({ ContentIssueDialog: () => null }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('shows stored content and dictionary status, then updates only the selected field', async () => {
  requests.get.mockResolvedValue(null)
  requests.post.mockResolvedValue({ patch: { meaning: 'n. 新释义' } })
  const refresh = vi.fn()
  render(<LibraryContentPreviewButton item={{
    kind: 'word', id: 'vocab-1', word: 'test', difficulty: 'L1', sortOrder: 0, meaning: 'n. 旧释义', synonyms: [],
  }} onUpdated={refresh} />)
  fireEvent.click(screen.getByRole('button', { name: '预览 test' }))
  expect(await screen.findByRole('tab', { name: /未生成/ })).toBeTruthy()
  expect(screen.getByText('旧释义')).toBeTruthy()
  expect(requests.post).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: '重新生成中文释义' }))
  expect(await screen.findByText('新释义')).toBeTruthy()
  expect(requests.post).toHaveBeenCalledWith(
    '/admin/insight-content/word/vocab-1/regenerate', { field: 'meaning' }, expect.anything(),
  )
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
})

it('uses the insight keyboard navigation to preview adjacent rows on the current page', async () => {
  requests.get.mockResolvedValue(null)
  const first = {
    kind: 'word' as const, id: 'vocab-1', word: 'first', difficulty: 'L1', sortOrder: 0, meaning: '第一个', synonyms: [],
  }
  const second = { ...first, id: 'vocab-2', word: 'second', meaning: '第二个' }
  render(<LibraryContentPreviewButton item={first} getPlaylist={() => [first, second]} onUpdated={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '预览 first' }))
  expect(screen.getByRole('dialog', { name: 'first' })).toBeTruthy()
  fireEvent.keyDown(window, { key: 'ArrowRight' })
  expect(screen.getByRole('dialog', { name: 'second' })).toBeTruthy()
  await waitFor(() => expect(requests.get).toHaveBeenLastCalledWith('/admin/content/library/vocabularies/vocab-2/dictionary'))
})
