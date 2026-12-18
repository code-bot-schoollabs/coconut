import { describe, expect, it } from 'vitest'
import { buildTimeline } from '../timeline'
import { buildRailPaths } from '../rail-geometry'
import { UIStore } from '../store'
import { buildRailRows, type RenderRow } from './chat/chat-utils'
import type { ChatMessage } from '../protocol'

const user = (id: string, seq: number, text: string): ChatMessage => ({ id, seq, role: 'user', text })
const assistant = (id: string, seq: number, text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  seq,
  role: 'assistant',
  text,
  ...extra,
})

describe('buildRailRows', () => {
  it('keeps every non-user row keyed consistently for rail measurement', () => {
    const timeline = buildTimeline(
      [
        user('u1', 1, 'hi'),
        assistant('a1', 2, '', { thinking: 'pondering', thinkingDone: true, thinkingMs: 1200 }),
        assistant('a2', 3, 'answer'),
      ],
      [],
    )

    const rows = buildRailRows(timeline, new Set())
    const keyed = rows.filter(
      (row): row is Exclude<RenderRow, { kind: 'user' }> => row.kind !== 'user',
    )

    expect(keyed.map((row) => row.railKey)).toEqual(keyed.map((row) => row.key))
    expect(keyed.find((row) => row.kind === 'thinking-group')?.railKey).toBe('a1-think')
    expect(keyed.find((row) => row.kind === 'thinking-para')?.railKey).toBe('a1-think-p0')
    expect(keyed.find((row) => row.kind === 'text')?.railKey).toBe('a2')
  })

  it('marks only the last paragraph of a live thinking group as live', () => {
    const timeline = buildTimeline(
      [assistant('a1', 2, '', { thinking: 'para one\n\npara two\n\npara three', thinkingDone: false })],
      [],
    )

    const rows = buildRailRows(timeline, new Set())
    const paras = rows.filter((row) => row.kind === 'thinking-para')

    expect(paras.map((row) => (row.kind === 'thinking-para' ? row.paragraph : null))).toEqual(['para one', 'para two', 'para three'])
    expect(paras.map((row) => (row.kind === 'thinking-para' ? row.isLive : null))).toEqual([false, false, true])
  })

  it('marks no paragraph live once thinking is done', () => {
    const timeline = buildTimeline(
      [assistant('a1', 2, '', { thinking: 'para one\n\npara two', thinkingDone: true, thinkingMs: 1200 })],
      [],
    )

    const rows = buildRailRows(timeline, new Set())
    const paras = rows.filter((row) => row.kind === 'thinking-para')

    expect(paras.map((row) => (row.kind === 'thinking-para' ? row.isLive : null))).toEqual([false, false])
  })

  it.each([
    { state: 'live-streaming', thinkingDone: false },
    { state: 'settled', thinkingDone: true },
  ])('connects every paragraph and the return to the statement in a $state thinking block', ({ thinkingDone }) => {
    const timeline = buildTimeline(
      [
        assistant('a1', 1, '', {
          thinking: 'para one\n\npara two',
          thinkingDone,
          thinkingMs: thinkingDone ? 1200 : undefined,
        }),
        assistant('a2', 2, 'answer'),
      ],
      [],
    )

    const rows = buildRailRows(timeline, new Set())
    const paths = buildRailPaths(rows, {
      'a1-think': { x: 10, top: 20, bottom: 30 },
      'a1-think-p0': { x: 30, top: 40, bottom: 50 },
      'a1-think-p1': { x: 30, top: 60, bottom: 70 },
      a2: { x: 10, top: 90, bottom: 100 },
    })

    expect(rows.filter((row) => row.kind === 'thinking-para')).toHaveLength(2)
    expect(paths).toEqual([
      { kind: 'line', d: 'M 30 50 L 30 60' },
      { kind: 'curve', d: 'M 10 30 L 10 31 Q 10 35 14 35 H 26 Q 30 35 30 39 L 30 40' },
      { kind: 'curve', d: 'M 30 70 L 30 71 Q 30 80 21 80 H 19 Q 10 80 10 89 L 10 90' },
    ])
  })

  it('collapses older thinking groups by default, keeping only the newest open', () => {
    const timeline = buildTimeline(
      [
        assistant('a1', 1, '', { thinking: 'first trace', thinkingDone: true, thinkingMs: 500 }),
        assistant('a2', 2, '', { thinking: 'second trace', thinkingDone: true, thinkingMs: 500 }),
      ],
      [],
    )

    const rows = buildRailRows(timeline, new Set())
    const groups = rows.filter((row) => row.kind === 'thinking-group')
    const paras = rows.filter((row) => row.kind === 'thinking-para')

    expect(groups.map((row) => row.key)).toEqual(['a1-think', 'a2-think'])
    expect(groups.map((row) => (row.kind === 'thinking-group' ? row.expanded : null))).toEqual([false, true])
    expect(paras.map((row) => (row.kind === 'thinking-para' ? row.parentKey : null))).toEqual(['a2-think'])
  })

  it('expands an older thinking group that was toggled open', () => {
    const timeline = buildTimeline(
      [
        assistant('a1', 1, '', { thinking: 'first trace', thinkingDone: true, thinkingMs: 500 }),
        assistant('a2', 2, '', { thinking: 'second trace', thinkingDone: true, thinkingMs: 500 }),
      ],
      [],
    )

    const rows = buildRailRows(timeline, new Set(['a1-think']))
    const groups = rows.filter((row) => row.kind === 'thinking-group')
    const paras = rows.filter((row) => row.kind === 'thinking-para')

    expect(groups.map((row) => (row.kind === 'thinking-group' ? row.expanded : null))).toEqual([true, true])
    expect(paras.map((row) => (row.kind === 'thinking-para' ? row.parentKey : null))).toEqual(['a1-think', 'a2-think'])
  })

  it('reconnects an older thinking group after auto-collapse, toggle collapse, and re-open', () => {
    const first = assistant('a1', 1, '', { thinking: 'first one\n\nfirst two', thinkingDone: true, thinkingMs: 500 })
    const second = assistant('a2', 2, '', { thinking: 'second trace', thinkingDone: true, thinkingMs: 500 })
    const oneThinking = buildTimeline([first], [])
    const bothThinking = buildTimeline([first, second, assistant('a3', 3, 'answer')], [])
    const ui = new UIStore()
    const positions = {
      'a1-think': { x: 10, top: 20, bottom: 30 },
      'a1-think-p0': { x: 30, top: 40, bottom: 50 },
      'a1-think-p1': { x: 30, top: 60, bottom: 70 },
      'a2-think': { x: 10, top: 90, bottom: 100 },
      'a2-think-p0': { x: 30, top: 120, bottom: 130 },
      a3: { x: 10, top: 150, bottom: 160 },
    }
    const rows = (timeline: ReturnType<typeof buildTimeline>) => buildRailRows(timeline, ui.state.expandedGroups)
    const paths = (timeline: ReturnType<typeof buildTimeline>) => buildRailPaths(rows(timeline), positions).map((path) => path.d)
    const expanded = (timeline: ReturnType<typeof buildTimeline>, key: string) => {
      const row = rows(timeline).find((candidate) => candidate.key === key)
      return row?.kind === 'thinking-group' ? row.expanded : undefined
    }
    const returnCurve = 'M 30 70 L 30 71 Q 30 80 21 80 H 19 Q 10 80 10 89 L 10 90'

    // The first block starts as the newest/auto-expanded block. A newer
    // thinking entry auto-collapses it without any explicit toggle.
    expect(expanded(oneThinking, 'a1-think')).toBe(true)
    expect(expanded(bothThinking, 'a1-think')).toBe(false)
    expect(expanded(bothThinking, 'a2-think')).toBe(true)

    // This is the non-newest block's real header-toggle flow: expand, collapse,
    // then expand again through the same expandedGroups state used by Chat.
    ui.expandGroup('a1-think')
    const reopened = paths(bothThinking)
    expect(reopened).toContain(returnCurve)
    ui.toggleGroup('a1-think')
    expect(expanded(bothThinking, 'a1-think')).toBe(false)
    expect(paths(bothThinking)).not.toContain(returnCurve)
    ui.toggleGroup('a1-think')
    expect(expanded(bothThinking, 'a1-think')).toBe(true)
    expect(paths(bothThinking)).toEqual(reopened)

    // The newest block remains auto-expanded even when its header is toggled.
    ui.toggleGroup('a2-think')
    ui.toggleGroup('a2-think')
    expect(expanded(bothThinking, 'a2-think')).toBe(true)
  })
})
