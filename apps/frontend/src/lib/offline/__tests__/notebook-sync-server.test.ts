import { describe, expect, it, vi } from 'vitest'
import { applyNotebookMutation } from '../../../../../backend/src/modules/sync/notebook-sync'
import { SyncService } from '../../../../../backend/src/modules/sync/sync.service'

function transaction() {
  const receipts = new Map<string, any>()
  let notebook: any = null
  const tx: any = {
    notebookSyncReceipt: {
      findUnique: vi.fn(async ({ where }: any) => receipts.get(where.userId_clientMutationId.clientMutationId) ?? null),
      create: vi.fn(async ({ data }: any) => { receipts.set(data.clientMutationId, data); return data }),
    },
    learningNotebook: {
      findFirst: vi.fn(async ({ where }: any) => notebook?.userId === where.userId && (!where.id || notebook.id === where.id) ? notebook : null),
      count: vi.fn(async () => 0),
      create: vi.fn(async ({ data }: any) => notebook = { ...data, version: 0, updatedAt: new Date('2026-11-14T01:00:00Z') }),
      update: vi.fn(async ({ data }: any) => notebook = { ...notebook, ...data, version: notebook.version + 1, updatedAt: new Date('2026-11-14T02:00:00Z') }),
    },
    learningNotebookItem: { updateMany: vi.fn(async () => ({ count: 0 })) },
  }
  return { tx, receipts, setNotebook: (value: any) => { notebook = value } }
}
const create = { entityType: 'notebook', entityId: 'local-book', clientMutationId: 'create', payload: { name: 'Offline', kind: 'custom', deleted: false, ownerId: 'a' } }

describe('server notebook acknowledgements', () => {
  it('binds an offline initialized system book to the existing user system book', async () => {
    const { tx, setNotebook } = transaction()
    setNotebook({ id: 'server-system', userId: 'a', name: '未分类', kind: 'uncategorized', version: 0, updatedAt: new Date() })
    const result = await applyNotebookMutation(tx, 'a', { ...create, payload: { ...create.payload, name: '未分类', kind: 'uncategorized' } })
    expect(result.remoteItem.id).toBe('server-system')
    expect(tx.learningNotebook.create).not.toHaveBeenCalled()
  })
  it('returns a durable receipt on retry without creating twice', async () => {
    const { tx } = transaction()
    const result = await applyNotebookMutation(tx, 'a', create)
    expect(await applyNotebookMutation(tx, 'a', create)).toEqual(result)
    expect(tx.learningNotebook.create).toHaveBeenCalledTimes(1)
  })
  it('chains a rename to its acknowledged predecessor', async () => {
    const { tx } = transaction()
    await applyNotebookMutation(tx, 'a', create)
    const result = await applyNotebookMutation(tx, 'a', { ...create, clientMutationId: 'rename', payload: { name: 'Renamed', deleted: false, predecessor: 'create' } })
    expect(result.remoteItem.name).toBe('Renamed')
    expect(result.remoteItem.version).toBe(1)
  })
  it('rejects another account and missing predecessors', async () => {
    const { tx } = transaction()
    await expect(applyNotebookMutation(tx, 'b', create)).rejects.toThrow('Account changed')
    await expect(applyNotebookMutation(tx, 'a', { ...create, payload: { ...create.payload, predecessor: 'missing' } })).rejects.toThrow('前置操作尚未同步')
  })
  it('preserves conflicts instead of applying stale changes', async () => {
    const { tx, setNotebook } = transaction()
    await applyNotebookMutation(tx, 'a', create)
    setNotebook({ id: 'local-book', userId: 'a', name: 'Other device', version: 4, updatedAt: new Date('2026-11-14T03:00:00Z') })
    await expect(applyNotebookMutation(tx, 'a', { ...create, clientMutationId: 'rename', payload: { name: 'Mine', deleted: false, predecessor: 'create' } })).rejects.toThrow('其他设备已修改')
    expect(tx.learningNotebook.update).not.toHaveBeenCalled()
  })
  it('does not resurrect a deleted notebook', async () => {
    const { tx, setNotebook } = transaction()
    setNotebook({ id: 'local-book', userId: 'a', version: 2, updatedAt: new Date(), deletedAt: new Date() })
    await expect(applyNotebookMutation(tx, 'a', create)).rejects.toThrow('学习本已在其他设备删除')
  })
  it('preserves mastery when collecting an already active association from another device', async () => {
    const { tx, setNotebook } = transaction()
    setNotebook({ id: 'book', userId: 'a', version: 0, updatedAt: new Date() })
    tx.expressionItem = { findFirst: vi.fn(async () => ({ id: 'expression', deletedAt: null })) }
    tx.learningNotebookItem.findUnique = vi.fn(async () => ({ masteryStatus: 'mastered', version: 0, updatedAt: new Date() }))
    tx.learningNotebookItem.upsert = vi.fn(async ({ update }: any) => ({ id: 'association', updatedAt: new Date(), ...update }))
    const result = await applyNotebookMutation(tx, 'a', { entityType: 'notebook_item', entityId: 'local-association', clientMutationId: 'collect', payload: {
      notebookId: 'book', deleted: false, intent: 'join', masteryStatus: 'learning', entry: { kind: 'word', text: 'hello' },
    } })
    expect(result.remoteItem.masteryStatus).toBe('mastered')
  })
  it('acknowledges superseded child operations after a notebook deletion', async () => {
    const { tx, setNotebook } = transaction()
    setNotebook({ id: 'local-book', userId: 'a', version: 2, updatedAt: new Date(), deletedAt: new Date() })
    const result = await applyNotebookMutation(tx, 'a', { entityType: 'notebook_item', entityId: 'item', clientMutationId: 'join', payload: { notebookId: 'local-book', deleted: false } })
    expect(result.remoteItem.superseded).toBe(true)
  })
  it('acknowledges an already-deleted notebook item without version conflict', async () => {
    const { tx, setNotebook } = transaction()
    setNotebook({ id: 'book', userId: 'a', version: 0, updatedAt: new Date() })
    const existing = {
      id: 'association',
      notebookId: 'book',
      expressionItemId: 'expression',
      masteryStatus: 'learning',
      version: 5,
      updatedAt: new Date('2026-11-17T03:00:00Z'),
      deletedAt: new Date('2026-11-17T03:00:00Z'),
    }
    tx.expressionItem = {
      findFirst: vi.fn(async ({ where }: any) => {
        if (where.deletedAt === null) return { id: 'expression', deletedAt: null }
        return null
      }),
      create: vi.fn(),
      update: vi.fn(),
    }
    tx.learningNotebookItem.findUnique = vi.fn(async () => existing)
    tx.learningNotebookItem.upsert = vi.fn()
    const result = await applyNotebookMutation(tx, 'a', {
      entityType: 'notebook_item',
      entityId: 'local-association',
      clientMutationId: 'delete-again',
      payload: {
        notebookId: 'book',
        deleted: true,
        intent: 'remove',
        masteryStatus: 'learning',
        baseVersion: 1,
        baseUpdatedAt: '2026-11-01T00:00:00.000Z',
        entry: { kind: 'chunk', text: "That's not my phone" },
      },
    })
    expect(result.remoteItem.id).toBe('association')
    expect(result.remoteItem.deletedAt).toBeTruthy()
    expect(tx.learningNotebookItem.upsert).not.toHaveBeenCalled()
  })
  it('does not create a shadow association when delete cannot find an active link', async () => {
    const { tx, setNotebook } = transaction()
    setNotebook({ id: 'book', userId: 'a', version: 0, updatedAt: new Date() })
    const active = { id: 'active', deletedAt: null, chunkText: 'no', updatedAt: new Date('2026-11-17T00:00:00Z') }
    tx.expressionItem = {
      findFirst: vi.fn(async ({ where }: any) => {
        if (where.id) return null
        if (where.deletedAt === null) return active
        return null
      }),
      create: vi.fn(),
      update: vi.fn(),
    }
    tx.learningNotebookItem.findFirst = vi.fn(async () => null)
    tx.learningNotebookItem.findUnique = vi.fn(async () => null)
    tx.learningNotebookItem.upsert = vi.fn()
    tx.learningNotebookItem.update = vi.fn()
    const result = await applyNotebookMutation(tx, 'a', {
      entityType: 'notebook_item',
      entityId: 'local-item',
      clientMutationId: 'del-active',
      payload: {
        notebookId: 'book',
        deleted: true,
        intent: 'remove',
        masteryStatus: 'learning',
        entry: { kind: 'chunk', text: 'no' },
      },
    })
    expect(result.remoteItem.alreadyGone).toBe(true)
    expect(result.remoteItem.deletedAt).toBeTruthy()
    expect(tx.expressionItem.create).not.toHaveBeenCalled()
    expect(tx.learningNotebookItem.upsert).not.toHaveBeenCalled()
    expect(tx.learningNotebookItem.update).not.toHaveBeenCalled()
  })

  it('soft-deletes by LearningNotebookItem.remoteId even when entry text would resolve elsewhere', async () => {
    const { tx, setNotebook } = transaction()
    setNotebook({ id: 'book', userId: 'a', version: 0, updatedAt: new Date() })
    const real = {
      id: 'association-real',
      notebookId: 'book',
      expressionItemId: 'error-sentence',
      masteryStatus: 'learning',
      version: 2,
      updatedAt: new Date('2026-11-17T01:00:00Z'),
      deletedAt: null,
      expressionItem: { id: 'error-sentence', type: 'error_sentence', chunkText: "That's not my phone", deletedAt: null },
    }
    tx.learningNotebookItem.findFirst = vi.fn(async ({ where }: any) => {
      if (where.id === 'association-real') return real
      return null
    })
    tx.learningNotebookItem.update = vi.fn(async ({ data }: any) => ({
      ...real,
      ...data,
      version: real.version + 1,
      updatedAt: new Date('2026-11-17T02:00:00Z'),
    }))
    tx.expressionItem = { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() }
    tx.learningNotebookItem.findUnique = vi.fn()
    tx.learningNotebookItem.upsert = vi.fn()
    const result = await applyNotebookMutation(tx, 'a', {
      entityType: 'notebook_item',
      entityId: 'local-item',
      clientMutationId: 'del-by-item-id',
      payload: {
        notebookId: 'book',
        remoteId: 'association-real',
        deleted: true,
        intent: 'remove',
        masteryStatus: 'learning',
        baseVersion: 2,
        baseUpdatedAt: '2026-11-17T01:00:00.000Z',
        entry: { kind: 'chunk', text: "That's not my phone", remoteId: 'wrong-expression' },
      },
    })
    expect(result.remoteId).toBe('association-real')
    expect(result.remoteItem.deletedAt).toBeTruthy()
    expect(tx.learningNotebookItem.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'association-real' },
    }))
    expect(tx.expressionItem.findFirst).not.toHaveBeenCalled()
    expect(tx.learningNotebookItem.upsert).not.toHaveBeenCalled()
  })

  it('resolves expression by entry.remoteId when joining without item remoteId', async () => {
    const { tx, setNotebook } = transaction()
    setNotebook({ id: 'book', userId: 'a', version: 0, updatedAt: new Date() })
    const target = { id: 'expr-remote', deletedAt: null, chunkText: '你好' }
    tx.expressionItem = {
      findFirst: vi.fn(async ({ where }: any) => {
        if (where.id === 'expr-remote') return target
        return { id: 'other', deletedAt: null, chunkText: '你好' }
      }),
      create: vi.fn(),
      update: vi.fn(),
    }
    tx.learningNotebookItem.findFirst = vi.fn(async () => null)
    tx.learningNotebookItem.findUnique = vi.fn(async ({ where }: any) => {
      expect(where.notebookId_expressionItemId.expressionItemId).toBe('expr-remote')
      return null
    })
    tx.learningNotebookItem.upsert = vi.fn(async ({ create }: any) => ({
      id: 'association',
      updatedAt: new Date(),
      version: 0,
      ...create,
      expressionItem: target,
    }))
    await applyNotebookMutation(tx, 'a', {
      entityType: 'notebook_item',
      entityId: 'local-item',
      clientMutationId: 'by-remote',
      payload: {
        notebookId: 'book',
        deleted: false,
        intent: 'join',
        masteryStatus: 'learning',
        entry: { kind: 'chunk', text: '你好', remoteId: 'expr-remote' },
      },
    })
    expect(tx.expressionItem.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'expr-remote', userId: 'a' }),
    }))
    expect(tx.learningNotebookItem.upsert).toHaveBeenCalled()
  })

  it('does not create ExpressionItem when delete resolves nothing', async () => {
    const { tx, setNotebook } = transaction()
    setNotebook({ id: 'book', userId: 'a', version: 0, updatedAt: new Date() })
    tx.expressionItem = {
      findFirst: vi.fn(async () => null),
      create: vi.fn(),
      update: vi.fn(),
    }
    tx.learningNotebookItem.findFirst = vi.fn(async () => null)
    tx.learningNotebookItem.findUnique = vi.fn()
    tx.learningNotebookItem.upsert = vi.fn()
    const result = await applyNotebookMutation(tx, 'a', {
      entityType: 'notebook_item',
      entityId: 'local-item',
      clientMutationId: 'del-missing',
      payload: {
        notebookId: 'book',
        deleted: true,
        intent: 'remove',
        masteryStatus: 'learning',
        entry: { kind: 'chunk', text: 'yes,it\'s my bad' },
      },
    })
    expect(result.remoteItem.alreadyGone).toBe(true)
    expect(tx.expressionItem.create).not.toHaveBeenCalled()
    expect(tx.learningNotebookItem.upsert).not.toHaveBeenCalled()
  })
})

describe('server batch push ordering', () => {
  it('applies notebook create then item status in one push via predecessor receipts', async () => {
    const { tx } = transaction()
    tx.expressionItem = {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => ({ id: 'expression-1', ...data, deletedAt: null })),
      update: vi.fn(async ({ data }: any) => ({ id: 'expression-1', ...data })),
    }
    tx.learningNotebookItem.findUnique = vi.fn(async () => null)
    tx.learningNotebookItem.upsert = vi.fn(async ({ create }: any) => ({
      id: 'association-1',
      updatedAt: new Date('2026-11-17T01:00:00Z'),
      version: 0,
      ...create,
      expressionItem: { id: 'expression-1', type: 'word', original: 'hello' },
    }))

    const createResult = await applyNotebookMutation(tx, 'a', create)
    expect(createResult.remoteItem.id).toBe('local-book')

    const status = await applyNotebookMutation(tx, 'a', {
      entityType: 'notebook_item',
      entityId: 'local-item',
      clientMutationId: 'status-1',
      payload: {
        notebookId: 'local-book',
        deleted: false,
        intent: 'status',
        masteryStatus: 'reviewing',
        predecessor: 'create',
        entry: { kind: 'word', text: 'hello' },
      },
    })
    expect(status.remoteItem.masteryStatus).toBe('reviewing')
    expect(tx.notebookSyncReceipt.create).toHaveBeenCalledTimes(2)
  })

  it('handles my_unit complete and check_in through SyncService.push', async () => {
    const upsert = vi.fn(async () => ({ id: 'progress' }))
    const checkIn = vi.fn(async () => ({
      date: '2026-11-17',
      earned: 10,
      points: 100,
      isMakeup: false,
      status: { today: '2026-11-17', checkedIn: true },
    }))
    const service = new SyncService(
      { userSceneProgress: { upsert } } as any,
      { checkIn } as any,
    )
    const result = await service.push('user-1', [
      { entityType: 'my_unit', entityId: 'scene-1', operation: 'complete', payload: {}, clientMutationId: 'c1' },
      {
        entityType: 'check_in',
        entityId: '2026-11-17',
        operation: 'create',
        payload: { ownerId: 'user-1', date: '2026-11-17', occurredAt: '2026-11-17T01:00:00Z', timeZone: 'Asia/Shanghai' },
        clientMutationId: 'c2',
      },
    ])
    expect(result.results.map((row) => row.status)).toEqual(['synced', 'synced'])
    expect(upsert).toHaveBeenCalled()
    expect(checkIn).toHaveBeenCalled()
    expect(result.results[1].remoteItem.earned).toBe(10)
  })
})

it('paginates more notebooks than one pull page without skipping', async () => {
  const updatedAt = new Date('2026-11-14T01:00:00Z')
  const data = Array.from({ length: 101 }, (_, index) => ({ id: String(index).padStart(4, '0'), updatedAt }))
  const findMany = vi.fn(async ({ where, take }: any) => {
    if (where.OR?.[0]?.deletedAt) return []
    return data.filter(row => row.updatedAt > where.OR[0].updatedAt.gt ||
      row.updatedAt.getTime() === where.OR[1].updatedAt.getTime() && row.id > where.OR[1].id.gt).slice(0, take)
  })
  const service = new SyncService({ learningNotebook: { findMany } } as any)
  const first = await service.pull('a', {}, ['learningNotebooks'])
  expect(first.changed.learningNotebooks).toHaveLength(100)
  expect(first.hasMore.learningNotebooks).toBe(true)
  const next = await service.pull('a', first.cursors as any, ['learningNotebooks'])
  expect(next.changed.learningNotebooks).toHaveLength(1)
  expect(next.changed.learningNotebooks[0].id).toBe('0100')
  expect(next.hasMore.learningNotebooks).toBe(false)
  expect(findMany.mock.calls.every(([args]: any) => args.where.userId === 'a')).toBe(true)
})
