import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'fs/promises'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import { PassThrough } from 'stream'
import { WebSocketServer } from 'ws'
import {
  detectAudioCaptureBackend,
  setAudioCaptureFactoryForTesting,
  startLinear16AudioCapture,
} from '../../native/audio_capture/index.js'
import {
  loadNativeImageProcessor,
  parseImageDimensions,
} from '../../native/image_processor/index.js'
import { App } from '../../src/components/app.js'
import { ComputerUseApprovalDialog } from '../../src/components/permissions/computer_use_approval_dialog.js'
import type {
  InteractivePermissionRequest,
  PermissionDialogResolution,
} from '../../src/components/permissions/types.js'
import { useClipboardImageHint } from '../../src/hooks/use_clipboard_image_hint.js'
import {
  useVoiceIntegration,
  VoiceStatusIndicator,
} from '../../src/hooks/use_voice_integration.js'
import { Text } from '../../src/ink/components/text.js'
import { render } from '../../src/ink/root.js'
import {
  computeLinear16RmsLevel,
  createSilencePcm16Frame,
  detectVoiceActivity,
  normalizePcm16Gain,
  VoiceRecordingController,
} from '../../src/services/voice.js'
import { createAppStateStore } from '../../src/state/app_state_store.js'
import type { AnyTool, ToolUseContext } from '../../src/tool.js'
import {
  encodeRgbaToPng,
  GLYPH_HEIGHT,
  GLYPH_WIDTH,
  renderAnsiToPng,
} from '../../src/utilities/ansi_to_png.js'
import {
  parseAnsiStyledLines,
  renderAnsiToSvg,
} from '../../src/utilities/ansi_to_svg.js'
import {
  AsciicastRecorder,
  parseAsciicast,
  renderAsciicastAtTimestamp,
  serializeAsciicast,
} from '../../src/utilities/asciicast.js'
import {
  COMPUTER_USE_ABORT_HINT,
  ComputerUseActionBadge,
  ComputerUseExecutor,
  ComputerUseResultView,
  ComputerUseSessionBanner,
  createMockComputerUseHostAdapter,
  createOsComputerUseHostAdapter,
  scaleNormalizedCoordinates,
} from '../../src/utilities/computer_use/index.js'
import {
  hasClipboardImage,
  readClipboardImagePng,
} from '../../src/utilities/screenshot_clipboard.js'

function createInkStreams(columns = 100, rows = 32) {
  const stdout = Object.assign(new PassThrough(), {
    columns,
    rows,
    isTTY: false,
  })
  const stdin = Object.assign(new PassThrough(), {
    isTTY: false,
    setRawMode: () => {},
  })
  return { stdout, stdin }
}

describe('Phase 13 Unit: Computer Use Executor & Approval UI, Voice PTT Loop, Native Image Processor, Clipboard & ANSI/Asciicast Exporters', () => {
  const tempDirs: string[] = []
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    setAudioCaptureFactoryForTesting(null)
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      if (fn) await fn().catch(() => {})
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  test('ComputerUseExecutor enforces display bounds, lock exclusivity, synthetic Escape exemption, and genuine Escape abort', async () => {
    const lockDir = await mkdtemp(join(tmpdir(), 'p13-cu-exec-'))
    tempDirs.push(lockDir)
    const lockPath = join(lockDir, 'computer-use.lock')

    // Coordinate scaling helper
    expect(
      scaleNormalizedCoordinates(
        500,
        250,
        { width: 1000, height: 1000 },
        { width: 1920, height: 1080 },
      ),
    ).toEqual({ x: 960, y: 270 })

    let clockMs = 10_000
    let abortCallbackCount = 0

    // When mock host adapter presses Escape, simulate the OS global hook observing Escape +35ms later
    let executorRef: ComputerUseExecutor | null = null
    const mockHost = createMockComputerUseHostAdapter({
      display: { width: 1280, height: 800, scaleFactor: 1, offsetX: 0, offsetY: 0 },
      onPressKey: key => {
        if (key.toLowerCase() === 'escape') {
          clockMs += 35
          executorRef?.handleObservedEscape(clockMs)
        }
      },
    })

    const alivePids = new Set<number>([4101, 4102])
    const executor = new ComputerUseExecutor({
      hostAdapter: mockHost,
      lockPath,
      pid: 4101,
      sessionId: 'cu-sess-1',
      isPidAlive: pid => alivePids.has(pid),
      now: () => clockMs,
      onEmergencyAbort: () => {
        abortCallbackCount += 1
      },
    })
    executorRef = executor

    const session = executor.startSession()
    expect(session.acquired).toBe(true)
    expect(executor.hasActiveSessionLock).toBe(true)

    // Contending executor on another live PID cannot execute while session lock is held
    const contender = new ComputerUseExecutor({
      hostAdapter: createMockComputerUseHostAdapter(),
      lockPath,
      pid: 4102,
      sessionId: 'cu-sess-2',
      isPidAlive: pid => alivePids.has(pid),
    })
    const blockedRes = await contender.execute({ action: 'cursor_position' })
    expect(blockedRes.ok).toBe(false)
    expect(blockedRes.error).toContain('4101')

    // Valid actions dispatch cleanly to mock host adapter
    const shotRes = await executor.execute({ action: 'screenshot' })
    expect(shotRes.ok).toBe(true)
    expect(shotRes.mediaType).toBe('image/png')
    expect(shotRes.screenshotBase64?.length).toBeGreaterThan(16)

    const scaledClick = await executor.execute(
      { action: 'left_click', x: 500, y: 500 },
      { sourceDimensions: { width: 1000, height: 1000 } },
    )
    expect(scaledClick.ok).toBe(true)
    expect(scaledClick.cursor).toEqual({ x: 640, y: 400 })

    // Out-of-bounds coordinates are rejected without invoking hostAdapter
    const historyLenBeforeInvalid = mockHost.history.length
    const oobMove = await executor.execute({
      action: 'mouse_move',
      x: 1500,
      y: 400,
    })
    expect(oobMove.ok).toBe(false)
    expect(oobMove.error).toContain('outside display bounds')
    expect(mockHost.history.length).toBe(historyLenBeforeInvalid)

    // Drag, scroll, type, list_windows, and focus_window
    expect(
      (
        await executor.execute({
          action: 'left_click_drag',
          startX: 100,
          startY: 100,
          x: 300,
          y: 250,
        })
      ).ok,
    ).toBe(true)
    expect(
      (
        await executor.execute({
          action: 'scroll',
          direction: 'down',
          amount: 4,
          x: 300,
          y: 250,
        })
      ).ok,
    ).toBe(true)
    expect(
      (await executor.execute({ action: 'type', text: 'npm test' })).ok,
    ).toBe(true)

    const winList = await executor.execute({ action: 'list_windows' })
    expect(winList.ok).toBe(true)
    expect(winList.windows?.length).toBe(2)

    const focusRes = await executor.execute({
      action: 'focus_window',
      title: 'Documentation',
    })
    expect(focusRes.ok).toBe(true)
    expect(focusRes.focusedWindow?.title).toContain('Documentation')

    // Agent sends synthetic Escape key -> observed at +35ms -> MUST NOT self-abort!
    const synthEsc = await executor.execute({ action: 'key', key: 'Escape' })
    expect(synthEsc.ok).toBe(true)
    expect(executor.isAborted).toBe(false)
    expect(abortCallbackCount).toBe(0)

    // Genuine user Escape press outside exemption window (+250ms) -> aborts & releases lock!
    clockMs += 250
    expect(executor.handleObservedEscape(clockMs)).toBe(true)
    expect(executor.isAborted).toBe(true)
    expect(abortCallbackCount).toBe(1)
    expect(executor.hasActiveSessionLock).toBe(false)

    // Subsequent actions reject with abortedByUser: true
    const afterAbort = await executor.execute({ action: 'cursor_position' })
    expect(afterAbort.ok).toBe(false)
    expect(afterAbort.abortedByUser).toBe(true)

    // Contender can now acquire the released lock
    const unblocked = await contender.execute({ action: 'cursor_position' })
    expect(unblocked.ok).toBe(true)

    // Verify OS host adapter command generation with deterministic runner
    const osCalls: Array<{ cmd: string; args: readonly string[] }> = []
    const linuxHost = createOsComputerUseHostAdapter({
      platform: 'linux',
      runner: async (cmd, args) => {
        osCalls.push({ cmd, args })
        return { stdout: Buffer.from('1920 1080\n'), stderr: '', exitCode: 0 }
      },
    })
    expect((await linuxHost.getDisplayGeometry()).width).toBe(1920)
    await linuxHost.moveMouse(120, 240)
    expect(osCalls[1]?.cmd).toBe('xdotool')
    expect(osCalls[1]?.args).toEqual(['mousemove', '120', '240'])
  })

  test('ComputerUseApprovalDialog, ActionBadge, ResultView, and SessionBanner render and resolve approvals cleanly', () => {
    const { stdout, stdin } = createInkStreams()
    const store = createAppStateStore()
    const resolutions: PermissionDialogResolution[] = []

    const fakeRequest: InteractivePermissionRequest = {
      id: 'cu-req-1',
      tool: { name: 'ComputerUse' } as unknown as AnyTool,
      toolName: 'ComputerUse',
      input: {
        action: 'left_click',
        x: 420,
        y: 315,
      },
      askDecision: {
        behavior: 'ask',
        message: 'Agent wants to click on the desktop window.',
      },
      toolUseId: 'tu-cu-1',
      context: {
        abortController: new AbortController(),
        messages: [],
      } as unknown as ToolUseContext,
      resolve: res => resolutions.push(res),
    }

    const inst = render(
      <App store={store}>
        <ComputerUseSessionBanner active sessionId="sess-99" currentAction="left_click">
          <ComputerUseActionBadge action={{ action: 'left_click', x: 420, y: 315 }} />
          <ComputerUseResultView
            result={{
              ok: true,
              action: 'left_click',
              cursor: { x: 420, y: 315 },
            }}
          />
          <ComputerUseApprovalDialog
            request={fakeRequest}
            onResolve={res => resolutions.push(res)}
          />
        </ComputerUseSessionBanner>
      </App>,
      { stdout, stdin },
    )

    const screenText = inst.ink.getPlainScreenLines().join('\n')
    expect(screenText).toContain('Computer Use Active')
    expect(screenText).toContain(COMPUTER_USE_ABORT_HINT)
    expect(screenText).toContain('Left Click')
    expect(screenText).toContain('(420, 315)')
    expect(screenText).toContain('[HIGH RISK]')
    expect(screenText).toContain('Allow for Session')
    expect(screenText).toContain('Deny')

    // Navigate down once to "Allow for Session" and press Enter
    stdin.write('\x1b[B')
    stdin.write('\r')
    inst.flush()

    expect(resolutions).toHaveLength(1)
    expect(resolutions[0]?.behavior).toBe('allow')
    if (resolutions[0]?.behavior === 'allow') {
      expect(resolutions[0].updatedPermissions?.[0]?.destination).toBe('session')
    }

    inst.unmount()
  })

  test('VoiceRecordingController, detectVoiceActivity, normalizePcm16Gain, and useVoiceIntegration stream audio to live transcript', async () => {
    // 1. Audio backend detector & graceful fallback
    expect(
      await detectAudioCaptureBackend(async bin => bin === 'ffmpeg'),
    ).toBe('ffmpeg')
    expect(await detectAudioCaptureBackend(async bin => bin === 'sox')).toBe(
      'sox',
    )
    expect(await detectAudioCaptureBackend(async () => false)).toBe('none')

    // Fallback without mock factory must not throw
    const fallbackHandle = startLinear16AudioCapture(() => {})
    expect(fallbackHandle.sampleRate).toBe(16_000)
    await fallbackHandle.stop()

    // 2. VAD + PCM16 gain normalization
    const silence = createSilencePcm16Frame(20)
    expect(detectVoiceActivity(silence)).toBe(false)

    const speechFrame = Buffer.alloc(640)
    for (let i = 0; i < 320; i++) {
      speechFrame.writeInt16LE(i % 2 === 0 ? 6000 : -6000, i * 2)
    }
    expect(detectVoiceActivity(speechFrame)).toBe(true)

    const boosted = normalizePcm16Gain(speechFrame, 2)
    expect(computeLinear16RmsLevel(boosted)).toBeGreaterThan(
      computeLinear16RmsLevel(speechFrame),
    )

    // 3. Spin up local mock STT WebSocket server + mock Linear16 capture factory
    const captureState: { push: ((chunk: Buffer) => void) | null } = {
      push: null,
    }
    let captureStoppedCount = 0
    setAudioCaptureFactoryForTesting(onChunk => {
      captureState.push = onChunk
      return {
        sampleRate: 16_000,
        channels: 1,
        async stop() {
          captureStoppedCount += 1
        },
      }
    })

    let wsReceivedBytes = 0
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    const wsPort = await new Promise<number>(resolve => {
      wss.on('listening', () => resolve((wss.address() as AddressInfo).port))
    })
    wss.on('connection', ws => {
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          wsReceivedBytes += (data as Buffer).byteLength
          ws.send(
            JSON.stringify({
              type: 'TranscriptText',
              data: 'export terminal ',
            }),
          )
          ws.send(
            JSON.stringify({ type: 'TranscriptText', data: 'to svg' }),
          )
        } else if (data.toString('utf8').includes('CloseStream')) {
          ws.send(JSON.stringify({ type: 'TranscriptEndpoint' }))
        }
      })
    })
    cleanups.push(
      () => new Promise<void>(resolve => wss.close(() => resolve())),
    )

    const wsUrl = `ws://127.0.0.1:${wsPort}/api/ws/speech_to_text/voice_stream`

    // Test VoiceRecordingController directly
    const controller = new VoiceRecordingController({
      wsUrlOverride: wsUrl,
      accessTokenOverride: 'tok_voice_p13',
      gain: 1.2,
    })
    expect(await controller.start()).toBe(true)
    expect(controller.isRecording).toBe(true)
    captureState.push?.(speechFrame)

    // Wait briefly for WS transcript frames
    await new Promise(r => setTimeout(r, 40))
    const snap = await controller.stop()
    expect(snap.isRecording).toBe(false)
    expect(snap.bufferedAudioBytes).toBe(640)
    expect(snap.peakRmsLevel).toBeGreaterThan(0.1)
    expect(snap.hasVoiceActivity).toBe(true)
    expect(snap.transcript).toBe('export terminal to svg')
    expect(wsReceivedBytes).toBe(640)
    expect(captureStoppedCount).toBe(1)

    // 4. Test useVoiceIntegration + <VoiceStatusIndicator /> inside Ink
    const committed: string[] = []
    let hookApi!: ReturnType<typeof useVoiceIntegration>

    function VoiceHarness() {
      const voice = useVoiceIntegration({
        enabled: true,
        wsUrlOverride: wsUrl,
        accessTokenOverride: 'tok_voice_p13',
        onTranscriptCommit: text => committed.push(text),
      })
      hookApi = voice
      return (
        <VoiceStatusIndicator
          isRecording={voice.isRecording}
          rmsLevel={voice.rmsLevel}
          liveTranscript={voice.liveTranscript}
          error={voice.error}
        />
      )
    }

    const { stdout, stdin } = createInkStreams()
    const inst = render(
      <App>
        <VoiceHarness />
      </App>,
      { stdout, stdin },
    )

    expect(await hookApi.startDictation()).toBe(true)
    captureState.push?.(speechFrame)
    await new Promise(r => setTimeout(r, 40))
    inst.flush()

    const liveScreen = inst.ink.getPlainScreenLines().join('\n')
    expect(liveScreen).toContain('REC')
    expect(liveScreen).toContain('export terminal to svg')

    const finalTranscript = await hookApi.stopDictation()
    expect(finalTranscript).toBe('export terminal to svg')
    expect(committed).toEqual(['export terminal to svg'])
    inst.unmount()
  })

  test('parseImageDimensions, loadNativeImageProcessor().resize, and screenshot_clipboard + useClipboardImageHint work across formats', async () => {
    // 1. PNG dimensions via pure-TS encoder
    const bigWidth = 120
    const bigHeight = 80
    const rgba = Buffer.alloc(bigWidth * bigHeight * 4, 180)
    const bigPng = encodeRgbaToPng(bigWidth, bigHeight, rgba)
    expect(parseImageDimensions(bigPng)).toEqual({
      width: 120,
      height: 80,
      format: 'png',
    })

    // 2. JPEG SOF0 & SOF2 headers
    const jpegSof0 = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
      0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b,
      0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
    ])
    expect(parseImageDimensions(jpegSof0)).toEqual({
      width: 640,
      height: 480,
      format: 'jpeg',
    })

    const jpegSof2 = Buffer.from([
      0xff, 0xd8, 0xff, 0xc2, 0x00, 0x0b, 0x08, 0x04, 0x38, 0x07, 0x80, 0x01,
      0x01, 0x11, 0x00,
    ])
    expect(parseImageDimensions(jpegSof2)).toEqual({
      width: 1920,
      height: 1080,
      format: 'jpeg',
    })

    // 3. GIF89a header (320x200 LE)
    const gifHeader = Buffer.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xc8, 0x00,
    ])
    expect(parseImageDimensions(gifHeader)).toEqual({
      width: 320,
      height: 200,
      format: 'gif',
    })

    // 4. WebP VP8X header (800x600 -> stored as width-1, height-1 in 24-bit LE)
    const webpVp8x = Buffer.alloc(30)
    webpVp8x.write('RIFF', 0, 'ascii')
    webpVp8x.writeUInt32LE(22, 4)
    webpVp8x.write('WEBP', 8, 'ascii')
    webpVp8x.write('VP8X', 12, 'ascii')
    webpVp8x.writeUInt32LE(10, 16)
    webpVp8x.writeUIntLE(800 - 1, 24, 3)
    webpVp8x.writeUIntLE(600 - 1, 27, 3)
    expect(parseImageDimensions(webpVp8x)).toEqual({
      width: 800,
      height: 600,
      format: 'webp',
    })

    // 5. NativeImageProcessor pass-through & oversized downscale
    const processor = loadNativeImageProcessor()
    expect(processor).not.toBeNull()

    const passThrough = await processor!.resize(bigPng, {
      maxWidth: 200,
      maxHeight: 200,
    })
    expect(passThrough.width).toBe(120)
    expect(passThrough.height).toBe(80)
    expect(passThrough.buffer).toBe(bigPng)

    const downscaled = await processor!.resize(bigPng, {
      maxWidth: 30,
      maxHeight: 30,
    })
    expect(downscaled.width).toBe(30)
    expect(downscaled.height).toBe(20)
    expect(downscaled.format).toBe('png')
    expect(parseImageDimensions(downscaled.buffer)).toEqual({
      width: 30,
      height: 20,
      format: 'png',
    })

    // 6. Clipboard screenshot detection & paste hook
    expect(await hasClipboardImage(async () => true)).toBe(true)
    expect(await hasClipboardImage(async () => false)).toBe(false)

    const clipImg = await readClipboardImagePng(async () => downscaled.buffer)
    expect(clipImg?.mediaType).toBe('image/png')
    expect(clipImg?.width).toBe(30)
    expect(clipImg?.height).toBe(20)

    let clipHook!: ReturnType<typeof useClipboardImageHint>
    function ClipHarness() {
      const hint = useClipboardImageHint({
        hasImageRunner: async () => true,
        readImageRunner: async () => downscaled.buffer,
      })
      clipHook = hint
      return <Text>{hint.hasImage ? 'CLIP_HAS_IMG' : 'CLIP_EMPTY'}</Text>
    }

    const { stdout, stdin } = createInkStreams()
    const inst = render(
      <App>
        <ClipHarness />
      </App>,
      { stdout, stdin },
    )

    expect(await clipHook.checkClipboard()).toBe(true)
    inst.flush()
    expect(inst.ink.getPlainScreenLines().join('\n')).toContain('CLIP_HAS_IMG')

    const pasted = await clipHook.pasteClipboardImage()
    expect(pasted?.width).toBe(30)
    expect(pasted?.height).toBe(20)
    inst.unmount()
  })

  test('renderAnsiToSvg, renderAnsiToPng, and AsciicastRecorder / parseAsciicast / renderAsciicastAtTimestamp produce standards-compliant outputs', () => {
    const sampleAnsi =
      '\x1b[1;32m✓ PASS\x1b[0m \x1b[38;5;208mwarn\x1b[0m \x1b[3;4;38;2;64;224;208;48;2;20;30;40m<tag>&ok\x1b[0m\n\x1b[2;7mINVERSE\x1b[0m'

    // 1. ANSI SGR parsing & standalone SVG export
    const parsedLines = parseAnsiStyledLines(sampleAnsi)
    expect(parsedLines).toHaveLength(2)
    expect(parsedLines[0]?.[0]?.bold).toBe(true)
    expect(parsedLines[0]?.[0]?.text).toBe('✓ PASS')

    const svg = renderAnsiToSvg(sampleAnsi, {
      title: 'Copilot Session <1>',
      columns: 60,
      theme: 'dark',
    })
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(svg.endsWith('</svg>')).toBe(true)
    expect(svg).toContain('Copilot Session &lt;1&gt;')
    expect(svg).toContain('&lt;tag&gt;&amp;ok')
    expect(svg).toContain('font-weight="bold"')
    expect(svg).toContain('font-style="italic"')
    expect(svg).toContain('text-decoration="underline"')
    expect(svg).toContain('#40e0d0') // 24-bit RGB (64, 224, 208)

    // 2. Pure-TS ANSI-to-PNG encoder & 8x14 bitmap glyph renderer
    const padding = 10
    const cols = 24
    const pngBuf = renderAnsiToPng(sampleAnsi, {
      columns: cols,
      padding,
      background: [16, 18, 24],
    })

    // Verify 8-byte PNG signature: \x89PNG\r\n\x1a\n
    expect(
      pngBuf
        .subarray(0, 8)
        .equals(
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        ),
    ).toBe(true)
    expect(pngBuf.toString('ascii', 12, 16)).toBe('IHDR')
    const ihdrWidth = pngBuf.readUInt32BE(16)
    const ihdrHeight = pngBuf.readUInt32BE(20)
    expect(ihdrWidth).toBe(cols * GLYPH_WIDTH + padding * 2)
    expect(ihdrHeight).toBe(2 * GLYPH_HEIGHT + padding * 2)
    expect(pngBuf.toString('ascii', pngBuf.byteLength - 8, pngBuf.byteLength - 4)).toBe(
      'IEND',
    )

    // 3. Asciinema v2 (.cast) recorder, serializer, parser, and timestamp frame stepper
    let nowMs = 1_700_000_000_000
    const recorder = new AsciicastRecorder({
      width: 50,
      height: 10,
      title: 'Phase 13 Demo',
      idleTimeLimit: 2,
      now: () => nowMs,
    })
    recorder.start(nowMs)
    nowMs += 200
    recorder.recordOutput('Building 10%', nowMs)
    nowMs += 300
    recorder.recordOutput('\rBuilding 100%\r\n', nowMs)
    nowMs += 500
    recorder.recordMarker('build-done', nowMs)
    nowMs += 5_000 // Clamped to +2.0s by idleTimeLimit: 2
    recorder.recordOutput('\x1b[32mAll checks passed!\x1b[0m', nowMs)
    const doc = recorder.stop(nowMs)

    expect(doc.header.version).toBe(2)
    expect(doc.header.width).toBe(50)
    expect(doc.header.duration).toBe(3)

    const castText = serializeAsciicast(doc.header, doc.events)
    const reparsed = parseAsciicast(castText)
    expect(reparsed.header.title).toBe('Phase 13 Demo')
    expect(reparsed.events).toHaveLength(4)

    // Step frame at t=0.25s (before carriage-return overwrite)
    expect(renderAsciicastAtTimestamp(castText, 0.25)).toBe('Building 10%')
    // Step frame at t=0.6s (after \r overwrite, before final line)
    expect(renderAsciicastAtTimestamp(castText, 0.6)).toBe('Building 100%')
    // Step frame at t=3.5s (complete output)
    expect(renderAsciicastAtTimestamp(reparsed, 3.5)).toBe(
      'Building 100%\nAll checks passed!',
    )
    expect(
      renderAsciicastAtTimestamp(reparsed, 3.5, { preserveAnsi: true }),
    ).toContain('\x1b[32m')
  })
})
