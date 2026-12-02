import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { WebSocketServer } from 'ws'
import {
  mulberry32,
  rollCompanion,
} from '../../src/buddy/index.js'
import { summarizeSubagentProgress } from '../../src/services/agent_summary/agent_summary.js'
import {
  clearTrackedMagicDocs,
  detectMagicDocHeader,
  inspectAndTrackMagicDoc,
  runMagicDocsMaintenance,
} from '../../src/services/magic_docs/magic_docs.js'
import { shouldFilterSuggestion } from '../../src/services/prompt_suggestion/prompt_suggestion.js'
import {
  abortOverlaySpeculation,
  acceptOverlaySpeculation,
  MAX_SPECULATION_TURNS,
  readThroughOverlay,
  recordSpeculationTurn,
  stageOverlayWrite,
  startOverlaySpeculation,
} from '../../src/services/prompt_suggestion/speculation.js'
import {
  recordTipShown,
  selectLeastRecentlyShownTip,
} from '../../src/services/tips/tip_scheduler.js'
import { formatToolUseBatchSummary } from '../../src/services/tool_use_summary/tool_use_summary.js'
import { computeLinear16RmsLevel } from '../../src/services/voice.js'
import { connectVoiceStream } from '../../src/services/voice_stream_stt.js'
import {
  encodeNativeMessage,
  ensureChromeSocketDirectory,
  getSocketFilePathForPid,
  NativeMessageDecoder,
  reapDeadPidSockets,
} from '../../src/utilities/claude_in_chrome/index.js'
import {
  acquireComputerUseLock,
  EscapeEmergencyAbortMonitor,
} from '../../src/utilities/computer_use/index.js'
import { createAssistantMessage } from '../../src/utilities/messages.js'
import { isVoiceModeEnabled } from '../../src/voice/voice_mode_enabled.js'

describe('Phase 12 Unit: CoW Speculation, Magic Docs, Tips, Voice STT, Buddy, Chrome Framing & Computer Use Lock', () => {
  const tempDirs: string[] = []
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    clearTrackedMagicDocs()
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      if (fn) await fn().catch(() => {})
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()
      if (d) await rm(d, { recursive: true, force: true }).catch(() => {})
    }
  })

  test('CoW file-overlay speculation commits on accept, rolls back cleanly on divergence, and enforces 20-turn cap', async () => {
    expect(shouldFilterSuggestion('NONE')).toBe(true)
    expect(shouldFilterSuggestion('/compact')).toBe(true)
    expect(shouldFilterSuggestion('Run unit tests')).toBe(false)

    const workspace = await mkdtemp(join(tmpdir(), 'p12-cow-'))
    const overlayRoot = await mkdtemp(join(tmpdir(), 'p12-overlay-'))
    tempDirs.push(workspace, overlayRoot)

    const targetFile = join(workspace, 'src', 'app.ts')
    await import('fs/promises').then(fs => fs.mkdir(join(workspace, 'src'), { recursive: true }))
    await writeFile(targetFile, 'export const v = 1\n', 'utf8')

    // 1. Divergence path -> workspace file untouched & overlay cleaned up
    const specDiverged = await startOverlaySpeculation({
      predictedPrompt: 'Update v to 2',
      workspaceRoot: workspace,
      overlayBaseDir: overlayRoot,
    })
    await stageOverlayWrite(specDiverged, 'src/app.ts', 'export const v = 2\n')
    expect(await readThroughOverlay(specDiverged, 'src/app.ts')).toBe(
      'export const v = 2\n',
    )
    expect(await readFile(targetFile, 'utf8')).toBe('export const v = 1\n')

    const divergedOutcome = await acceptOverlaySpeculation(
      specDiverged,
      'Actually do something else',
    )
    expect(divergedOutcome.committed).toBe(false)
    expect(await readFile(targetFile, 'utf8')).toBe('export const v = 1\n')

    // 2. Acceptance path -> commits overlay edits into workspace + enforces 20-turn cap
    const specAccepted = await startOverlaySpeculation({
      predictedPrompt: 'Run fix',
      workspaceRoot: workspace,
      overlayBaseDir: overlayRoot,
    })
    for (let i = 0; i < MAX_SPECULATION_TURNS; i++) {
      expect(await recordSpeculationTurn(specAccepted, [])).toBe(true)
    }
    expect(await recordSpeculationTurn(specAccepted, [])).toBe(false)
    await expect(
      stageOverlayWrite(specAccepted, 'src/app.ts', 'blocked'),
    ).rejects.toThrow(/turn cap/i)

    const specCommit = await startOverlaySpeculation({
      predictedPrompt: 'Upgrade v to 3',
      workspaceRoot: workspace,
      overlayBaseDir: overlayRoot,
    })
    await stageOverlayWrite(specCommit, 'src/app.ts', 'export const v = 3\n')
    const acceptedOutcome = await acceptOverlaySpeculation(
      specCommit,
      'Upgrade v to 3',
    )
    expect(acceptedOutcome.committed).toBe(true)
    expect(await readFile(targetFile, 'utf8')).toBe('export const v = 3\n')
    await abortOverlaySpeculation(specAccepted)
  })

  test('Magic Docs header detection, 30s subagent & tool-batch summaries, and LRU tip scheduler work deterministically', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'p12-magic-'))
    tempDirs.push(dir)
    const docPath = join(dir, 'ARCHITECTURE.md')
    const initialDoc =
      '# MAGIC DOC: System Architecture\n_Keep concise and list module boundaries_\n\n## Core\n- Phase 1\n'
    await writeFile(docPath, initialDoc, 'utf8')

    const parsed = inspectAndTrackMagicDoc(docPath, initialDoc)
    expect(parsed).toEqual({
      title: 'System Architecture',
      instructions: 'Keep concise and list module boundaries',
    })
    expect(detectMagicDocHeader('# Normal Markdown\n')).toBeNull()

    const updated = await runMagicDocsMaintenance(async ({ currentContent }) => {
      return `${currentContent}- Phase 12\n`
    })
    expect(updated).toEqual([docPath])
    expect(await readFile(docPath, 'utf8')).toContain('- Phase 12')

    const msg = createAssistantMessage({ content: 'Refactoring transport layer' })
    expect(summarizeSubagentProgress([msg])).toBe('Refactoring transport layer')
    expect(
      formatToolUseBatchSummary([
        { toolName: 'Read' },
        { toolName: 'Read' },
        { toolName: 'Edit' },
      ]),
    ).toBe('Executed 3 tools: Read ×2, Edit')

    // Tip scheduler prioritizes never-shown then least-recently-shown
    const tips = [
      { id: 't1', text: 'Tip 1', cooldownSessions: 2 },
      { id: 't2', text: 'Tip 2', cooldownSessions: 2 },
    ]
    const first = selectLeastRecentlyShownTip({
      currentSessionNumber: 5,
      history: { t1: 1 },
      tips,
    })
    expect(first?.id).toBe('t2')
    const hist2 = recordTipShown({ t1: 1 }, 't2', 5)
    const second = selectLeastRecentlyShownTip({
      currentSessionNumber: 6,
      history: hist2,
      tips,
    })
    expect(second?.id).toBe('t1')
  })

  test('Voice mode stays disabled by default, streams 16kHz Linear16 PCM -> live transcript over WS, and Mulberry32 Buddy is deterministic', async () => {
    expect(isVoiceModeEnabled()).toBe(false)

    // Mulberry32 deterministic companion check
    const rngA = mulberry32(12345)
    const rngB = mulberry32(12345)
    expect([rngA(), rngA(), rngA()]).toEqual([rngB(), rngB(), rngB()])
    expect(rollCompanion('user_uuid_abc')).toEqual(
      rollCompanion('user_uuid_abc'),
    )

    // 16kHz Linear16 PCM RMS + WS streaming STT
    const pcm = Buffer.alloc(320)
    pcm.writeInt16LE(16384, 0)
    expect(computeLinear16RmsLevel(pcm)).toBeGreaterThan(0)

    let receivedBinaryBytes = 0
    let receivedQuery = ''
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    const wsPort = await new Promise<number>(resolve => {
      wss.on('listening', () => resolve((wss.address() as AddressInfo).port))
    })
    wss.on('connection', (ws, req) => {
      receivedQuery = req.url ?? ''
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          receivedBinaryBytes += (data as Buffer).byteLength
          ws.send(JSON.stringify({ type: 'TranscriptText', data: 'fix the ' }))
          ws.send(JSON.stringify({ type: 'TranscriptText', data: 'flaky test' }))
        } else if (data.toString('utf8').includes('CloseStream')) {
          ws.send(JSON.stringify({ type: 'TranscriptEndpoint' }))
        }
      })
    })
    cleanups.push(
      () => new Promise<void>(resolve => wss.close(() => resolve())),
    )

    const transcripts: Array<{ text: string; isFinal: boolean }> = []
    const conn = await connectVoiceStream(
      {
        onTranscript: (text, isFinal) => transcripts.push({ text, isFinal }),
        onError: () => {},
        onClose: () => {},
      },
      {
        wsUrlOverride: `ws://127.0.0.1:${wsPort}/api/ws/speech_to_text/voice_stream`,
        accessTokenOverride: 'voice_oauth_tok',
        keyterms: ['Copilot CLI'],
      },
    )
    expect(conn).not.toBeNull()
    conn!.send(pcm)
    const finSource = await conn!.finalize()
    expect(finSource).toBe('post_closestream_endpoint')
    expect(receivedBinaryBytes).toBe(320)
    expect(receivedQuery).toContain('sample_rate=16000')
    expect(receivedQuery).toContain('encoding=linear16')
    expect(
      transcripts
        .filter(t => !t.isFinal)
        .map(t => t.text)
        .join(''),
    ).toBe('fix the flaky test')
  })

  test('Chrome 4-byte LE Native Messaging framing, 0o700 dead-PID socket reaping, and Computer Use O_EXCL lock + 100ms Esc exemption work cleanly', async () => {
    // 1. 4-byte LE Native Messaging framing across split & coalesced chunks
    const f1 = encodeNativeMessage({ type: 'ping', id: 1 })
    const f2 = encodeNativeMessage({ type: 'navigate', url: 'https://example.com' })
    expect(f1.readUInt32LE(0)).toBe(f1.byteLength - 4)

    const combined = Buffer.concat([f1, f2])
    const decoder = new NativeMessageDecoder()
    expect(decoder.push(combined.subarray(0, 3))).toEqual([])
    expect(decoder.push(combined.subarray(3, 12))).toEqual([])
    const decoded = decoder.push(combined.subarray(12))
    expect(decoded).toEqual([
      { type: 'ping', id: 1 },
      { type: 'navigate', url: 'https://example.com' },
    ])

    // 2. 0o700 socket dir + dead-PID socket reaping
    const sockDir = await mkdtemp(join(tmpdir(), 'p12-chrome-sock-'))
    tempDirs.push(sockDir)
    const ensured = ensureChromeSocketDirectory(sockDir)
    expect(ensured.mode).toBe(0o700)

    await writeFile(getSocketFilePathForPid(sockDir, 99991), '', 'utf8')
    await writeFile(getSocketFilePathForPid(sockDir, 99992), '', 'utf8')
    const reaped = reapDeadPidSockets(sockDir, pid => pid === 99992)
    expect(reaped).toEqual([99991])

    // 3. Computer Use O_EXCL multi-instance lock contention
    const lockDir = await mkdtemp(join(tmpdir(), 'p12-cu-lock-'))
    tempDirs.push(lockDir)
    const lockPath = join(lockDir, 'computer-use.lock')
    const aliveSet = new Set<number>([7001, 7002])

    const holder1 = acquireComputerUseLock({
      lockPath,
      pid: 7001,
      sessionId: 'sess_a',
      isPidAlive: pid => aliveSet.has(pid),
    })
    expect(holder1.acquired).toBe(true)

    const contender = acquireComputerUseLock({
      lockPath,
      pid: 7002,
      sessionId: 'sess_b',
      isPidAlive: pid => aliveSet.has(pid),
    })
    expect(contender.acquired).toBe(false)
    if (!contender.acquired) {
      expect(contender.holder?.pid).toBe(7001)
    }

    // Dead PID 7001 is reclaimed cleanly by 7002
    aliveSet.delete(7001)
    const reclaimed = acquireComputerUseLock({
      lockPath,
      pid: 7002,
      sessionId: 'sess_b',
      isPidAlive: pid => aliveSet.has(pid),
    })
    expect(reclaimed.acquired).toBe(true)
    if (reclaimed.acquired) reclaimed.release()

    // 4. System-wide Esc emergency abort with 100ms synthetic-key punch-through exemption
    let abortFiredCount = 0
    const monitor = new EscapeEmergencyAbortMonitor({
      onEmergencyAbort: () => {
        abortFiredCount += 1
      },
    })
    monitor.recordSyntheticEscapeSent(1_000)
    // Observed at +60ms (within 100ms window) -> exempted!
    expect(monitor.handleObservedEscape(1_060)).toBe(false)
    expect(abortFiredCount).toBe(0)

    // Genuine user Esc outside window -> aborts immediately!
    monitor.recordSyntheticEscapeSent(2_000)
    expect(monitor.handleObservedEscape(2_150)).toBe(true)
    expect(abortFiredCount).toBe(1)
    expect(monitor.isAborted).toBe(true)
  })
})
