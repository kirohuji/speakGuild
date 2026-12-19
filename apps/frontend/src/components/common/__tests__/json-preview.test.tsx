// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { JsonPreview, summarizeJsonValue } from '../json-preview'

afterEach(cleanup)

it('summarizes verify results and nested objects for collapsed headers', () => {
  expect(summarizeJsonValue(null)).toBe('无数据')
  expect(summarizeJsonValue({ confirmed: true, reason: '题干与答案冲突' })).toBe('已确认 · 题干与答案冲突')
  expect(summarizeJsonValue({ prompt: 'Translate this', extra: 1 })).toBe('Translate this · 2 个字段')
})

it('expands nested json nodes and can collapse the tree', async () => {
  const user = userEvent.setup()
  render(
    <JsonPreview
      value={{
        confirmed: true,
        item: { prompt: 'Hello', answers: ['Hi'] },
      }}
    />,
  )

  expect(screen.getByText('"confirmed"')).toBeTruthy()
  expect(screen.getByText('"item"')).toBeTruthy()
  expect(screen.queryByText('"prompt"')).toBeNull()

  await user.click(screen.getByText('{ 2 keys }'))
  expect(screen.getByText('"prompt"')).toBeTruthy()

  await user.click(screen.getByRole('button', { name: '全部收起' }))
  expect(screen.queryByText('"confirmed"')).toBeNull()
  expect(screen.getByText('{ 2 keys }')).toBeTruthy()
})
