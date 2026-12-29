import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  rateLimitGlobal: vi.fn(),
  isSameOrigin: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: mocks.createClient,
}))

vi.mock('@/lib/rateLimit', () => ({
  rateLimitGlobal: mocks.rateLimitGlobal,
  rateLimitResponse: vi.fn(() => new Response(null, { status: 429 })),
}))

vi.mock('@/lib/requestGuard', () => ({
  isSameOrigin: mocks.isSameOrigin,
}))

import { GET, POST, DELETE } from '../../app/api/continue-watching/route'

interface FakeRow {
  id: string
  content_id: number
  content_type: string
  title: string
  season_number: number | null
  episode_number: number | null
  progress_seconds: number
  duration_seconds: number
  progress_percentage: number
  is_completed: boolean
  [key: string]: unknown
}

interface SupabaseCall {
  method: string
  args: unknown[]
}

function makeSupabase(options: {
  user?: { id: string } | null
  lookup?: { data: FakeRow[]; error: unknown }
  write?: { data: FakeRow | null; error: unknown }
  deleteResult?: { error: unknown }
} = {}) {
  const calls: SupabaseCall[] = []
  const lookup = options.lookup ?? { data: [], error: null }
  const write = options.write ?? { data: null, error: null }
  const deleteResult = options.deleteResult ?? { error: null }
  const from = vi.fn((_table: string) => {
    let mode: 'lookup' | 'write' | 'delete' = 'lookup'
    const chain: Record<string, unknown> = {}
    const record = (method: string) => (...args: unknown[]) => {
      calls.push({ method, args })
      return chain
    }
    chain.select = record('select')
    chain.eq = record('eq')
    chain.neq = record('neq')
    chain.order = record('order')
    chain.limit = record('limit')
    chain.update = (payload: unknown) => {
      calls.push({ method: 'update', args: [payload] })
      mode = 'write'
      return chain
    }
    chain.insert = (payload: unknown) => {
      calls.push({ method: 'insert', args: [payload] })
      mode = 'write'
      return chain
    }
    chain.delete = () => {
      calls.push({ method: 'delete', args: [] })
      mode = 'delete'
      return chain
    }
    chain.single = () => {
      calls.push({ method: 'single', args: [] })
      return Promise.resolve(mode === 'write' ? write : lookup)
    }
    chain.then = (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown
    ) => {
      const result = mode === 'write' ? write : mode === 'delete' ? deleteResult : lookup
      return Promise.resolve(result).then(onFulfilled, onRejected)
    }
    return chain
  })

  return {
    calls,
    supabase: {
      auth: {
        getUser: vi.fn(async () => ({
          data: { user: options.user === undefined ? { id: 'user-1' } : options.user },
        })),
      },
      from,
    },
  }
}

const movieRow = (over: Partial<FakeRow> = {}): FakeRow => ({
  id: 'row-1',
  content_id: 603,
  content_type: 'movie',
  title: 'Gladiator',
  season_number: null,
  episode_number: null,
  progress_seconds: 500,
  duration_seconds: 1000,
  progress_percentage: 50,
  is_completed: false,
  ...over,
})

const showRow = (over: Partial<FakeRow> = {}): FakeRow => ({
  id: 'row-tv',
  content_id: 1399,
  content_type: 'tv',
  title: 'Game of Thrones',
  season_number: 1,
  episode_number: 1,
  progress_seconds: 600,
  duration_seconds: 3000,
  progress_percentage: 20,
  is_completed: false,
  ...over,
})

function getRequest(query = '') {
  return new NextRequest(`http://localhost/api/continue-watching${query}`)
}

function postRequest(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/continue-watching', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  mocks.createClient.mockReset()
  mocks.rateLimitGlobal.mockReset()
  mocks.rateLimitGlobal.mockResolvedValue({ success: true, remaining: 10, retryAfterSeconds: 0 })
  mocks.isSameOrigin.mockReset()
  mocks.isSameOrigin.mockReturnValue(true)
})

describe('GET /api/continue-watching', () => {
  it('filters by content_id and content_type when given', async () => {
    const row = movieRow()
    const { supabase, calls } = makeSupabase({ lookup: { data: [row], error: null } })
    mocks.createClient.mockResolvedValue(supabase)

    const response = await GET(getRequest('?content_id=603&content_type=movie'))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([row])
    expect(calls).toContainEqual({ method: 'eq', args: ['content_id', 603] })
    expect(calls).toContainEqual({ method: 'eq', args: ['content_type', 'movie'] })
  })

  it('rejects a malformed content filter', async () => {
    const { supabase } = makeSupabase()
    mocks.createClient.mockResolvedValue(supabase)

    const badId = await GET(getRequest('?content_id=abc&content_type=movie'))
    expect(badId.status).toBe(400)

    const badType = await GET(getRequest('?content_id=603&content_type=person'))
    expect(badType.status).toBe(400)
  })
})

describe('POST /api/continue-watching', () => {
  it('does not lower progress for the same movie', async () => {
    const existing = movieRow()
    const { supabase, calls } = makeSupabase({
      lookup: { data: [existing], error: null },
      write: { data: movieRow({ progress_seconds: 0, progress_percentage: 0 }), error: null },
    })
    mocks.createClient.mockResolvedValue(supabase)

    const response = await POST(
      postRequest({
        content_id: 603,
        content_type: 'movie',
        title: 'Gladiator',
        progress_seconds: 0,
        duration_seconds: 1000,
        is_completed: false,
      })
    )

    expect(response.status).toBe(200)
    expect(calls.some((call) => call.method === 'update' || call.method === 'insert')).toBe(false)
    const body = await response.json()
    expect(body.item.progress_seconds).toBe(500)
  })

  it('does not clear is_completed for the same movie', async () => {
    const existing = movieRow({
      progress_seconds: 1000,
      progress_percentage: 100,
      is_completed: true,
    })
    const { supabase, calls } = makeSupabase({
      lookup: { data: [existing], error: null },
      write: {
        data: movieRow({ progress_seconds: 1200, progress_percentage: 100, is_completed: false }),
        error: null,
      },
    })
    mocks.createClient.mockResolvedValue(supabase)

    const response = await POST(
      postRequest({
        content_id: 603,
        content_type: 'movie',
        title: 'Gladiator',
        progress_seconds: 1200,
        duration_seconds: 1000,
        is_completed: false,
      })
    )

    expect(response.status).toBe(200)
    expect(calls.some((call) => call.method === 'update')).toBe(false)
    const body = await response.json()
    expect(body.item.is_completed).toBe(true)
    expect(body.item.progress_seconds).toBe(1000)
  })

  it('does not lower progress for the same TV episode', async () => {
    const existing = showRow()
    const { supabase, calls } = makeSupabase({
      lookup: { data: [existing], error: null },
      write: { data: showRow({ progress_seconds: 30 }), error: null },
    })
    mocks.createClient.mockResolvedValue(supabase)

    const response = await POST(
      postRequest({
        content_id: 1399,
        content_type: 'tv',
        title: 'Game of Thrones',
        season_number: 1,
        episode_number: 1,
        progress_seconds: 30,
        duration_seconds: 3000,
        is_completed: false,
      })
    )

    expect(response.status).toBe(200)
    expect(calls.some((call) => call.method === 'update')).toBe(false)
    const body = await response.json()
    expect(body.item.progress_seconds).toBe(600)
  })

  it('allows a different episode to replace the row', async () => {
    const existing = showRow()
    const nextEpisode = showRow({ episode_number: 2, progress_seconds: 0, progress_percentage: 0 })
    const { supabase, calls } = makeSupabase({
      lookup: { data: [existing], error: null },
      write: { data: nextEpisode, error: null },
    })
    mocks.createClient.mockResolvedValue(supabase)

    const response = await POST(
      postRequest({
        content_id: 1399,
        content_type: 'tv',
        title: 'Game of Thrones',
        season_number: 1,
        episode_number: 2,
        progress_seconds: 0,
        duration_seconds: 3000,
        is_completed: false,
      })
    )

    expect(response.status).toBe(200)
    const updateCall = calls.find((call) => call.method === 'update')
    expect(updateCall).toBeDefined()
    expect(updateCall?.args[0]).toMatchObject({
      season_number: 1,
      episode_number: 2,
      progress_seconds: 0,
      is_completed: false,
    })
  })

  it('still saves higher progress and new completion for the same movie', async () => {
    const existing = movieRow()
    const updated = movieRow({
      progress_seconds: 1000,
      progress_percentage: 100,
      is_completed: true,
    })
    const { supabase, calls } = makeSupabase({
      lookup: { data: [existing], error: null },
      write: { data: updated, error: null },
    })
    mocks.createClient.mockResolvedValue(supabase)

    const response = await POST(
      postRequest({
        content_id: 603,
        content_type: 'movie',
        title: 'Gladiator',
        progress_seconds: 1000,
        duration_seconds: 1000,
        is_completed: true,
      })
    )

    expect(response.status).toBe(200)
    const updateCall = calls.find((call) => call.method === 'update')
    expect(updateCall?.args[0]).toMatchObject({
      progress_seconds: 1000,
      progress_percentage: 100,
      is_completed: true,
    })
  })

  it('inserts a new entry when no row exists', async () => {
    const inserted = movieRow()
    const { supabase, calls } = makeSupabase({
      lookup: { data: [], error: null },
      write: { data: inserted, error: null },
    })
    mocks.createClient.mockResolvedValue(supabase)

    const response = await POST(
      postRequest({
        content_id: 603,
        content_type: 'movie',
        title: 'Gladiator',
        progress_seconds: 500,
        duration_seconds: 1000,
        is_completed: false,
      })
    )

    expect(response.status).toBe(200)
    expect(calls.some((call) => call.method === 'insert')).toBe(true)
  })
})

describe('DELETE /api/continue-watching', () => {
  it('deletes by content_id and content_type only, ignoring episode params', async () => {
    const { supabase, calls } = makeSupabase()
    mocks.createClient.mockResolvedValue(supabase)

    const response = await DELETE(
      new NextRequest(
        'http://localhost/api/continue-watching?content_id=1399&content_type=tv&season_number=1&episode_number=2',
        { method: 'DELETE' }
      )
    )

    expect(response.status).toBe(200)
    expect(calls).toContainEqual({ method: 'delete', args: [] })
    expect(calls).toContainEqual({ method: 'eq', args: ['content_id', 1399] })
    expect(calls).toContainEqual({ method: 'eq', args: ['content_type', 'tv'] })
    expect(calls.some((call) =>
      call.method === 'eq' &&
      (call.args[0] === 'season_number' || call.args[0] === 'episode_number')
    )).toBe(false)
  })
})
