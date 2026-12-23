import { spawn } from 'child_process'
import { readFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import type {
  ComputerUseHostAdapter,
  ComputerUseMouseButton,
  ComputerUseScrollDirection,
  DisplayGeometry,
  WindowInfo,
} from './types.js'

// Valid 1x1 dark PNG for deterministic mock screenshot capture
const MOCK_PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC',
  'base64',
)

export type OsCommandResult = {
  stdout: Buffer
  stderr: string
  exitCode: number
}

export type OsCommandRunner = (
  command: string,
  args: readonly string[],
  options?: { timeoutMs?: number },
) => Promise<OsCommandResult>

export function scaleNormalizedCoordinates(
  x: number,
  y: number,
  sourceDim: { width: number; height: number },
  targetDim: { width: number; height: number },
): { x: number; y: number } {
  if (
    sourceDim.width <= 0 ||
    sourceDim.height <= 0 ||
    targetDim.width <= 0 ||
    targetDim.height <= 0
  ) {
    return { x: Math.round(x), y: Math.round(y) }
  }
  const scaledX = Math.round((x / sourceDim.width) * targetDim.width)
  const scaledY = Math.round((y / sourceDim.height) * targetDim.height)
  return {
    x: Math.min(Math.max(0, scaledX), Math.max(0, targetDim.width - 1)),
    y: Math.min(Math.max(0, scaledY), Math.max(0, targetDim.height - 1)),
  }
}

const defaultOsCommandRunner: OsCommandRunner = (
  command,
  args,
  options,
): Promise<OsCommandResult> => {
  const timeoutMs = options?.timeoutMs ?? 10_000
  return new Promise<OsCommandResult>((resolve, reject) => {
    const child = spawn(command, [...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let settled = false

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        child.kill()
        reject(new Error(`Command "${command}" timed out after ${timeoutMs}ms`))
      }
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    child.on('error', err => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        reject(err)
      }
    })
    child.on('close', code => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        resolve({
          stdout: Buffer.concat(stdoutChunks),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          exitCode: code ?? 1,
        })
      }
    })
  })
}

const WIN32_USER32_PINVOKE = `
if (-not ('CopilotWin32Input' -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class CopilotWin32Input {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, IntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
}
`.trim()

function escapeSendKeysLiteral(text: string): string {
  let out = ''
  for (const ch of text) {
    if ('+^%~(){}[]'.includes(ch)) {
      out += `{${ch}}`
    } else if (ch === '\n') {
      out += '{ENTER}'
    } else if (ch === '\r') {
      // skip CR when paired with LF
    } else if (ch === '\t') {
      out += '{TAB}'
    } else {
      out += ch
    }
  }
  return out
}

function mapKeyToWindowsSendKeys(key: string): string {
  const parts = key
    .split('+')
    .map(p => p.trim())
    .filter(Boolean)
  let prefix = ''
  let mainKey = key.trim()

  if (parts.length > 1) {
    mainKey = parts[parts.length - 1]!
    for (let i = 0; i < parts.length - 1; i++) {
      const mod = parts[i]!.toLowerCase()
      if (mod === 'ctrl' || mod === 'control') prefix += '^'
      else if (mod === 'alt' || mod === 'option') prefix += '%'
      else if (mod === 'shift') prefix += '+'
    }
  }

  const normalized = mainKey.toLowerCase()
  const keyTable: Record<string, string> = {
    esc: '{ESC}',
    escape: '{ESC}',
    enter: '{ENTER}',
    return: '{ENTER}',
    tab: '{TAB}',
    backspace: '{BACKSPACE}',
    delete: '{DELETE}',
    del: '{DELETE}',
    insert: '{INSERT}',
    home: '{HOME}',
    end: '{END}',
    pageup: '{PGUP}',
    page_up: '{PGUP}',
    pagedown: '{PGDN}',
    page_down: '{PGDN}',
    up: '{UP}',
    arrowup: '{UP}',
    down: '{DOWN}',
    arrowdown: '{DOWN}',
    left: '{LEFT}',
    arrowleft: '{LEFT}',
    right: '{RIGHT}',
    arrowright: '{RIGHT}',
    space: ' ',
    f1: '{F1}',
    f2: '{F2}',
    f3: '{F3}',
    f4: '{F4}',
    f5: '{F5}',
    f6: '{F6}',
    f7: '{F7}',
    f8: '{F8}',
    f9: '{F9}',
    f10: '{F10}',
    f11: '{F11}',
    f12: '{F12}',
  }

  const mapped =
    keyTable[normalized] ??
    (mainKey.length === 1 ? escapeSendKeysLiteral(mainKey.toLowerCase()) : `{${mainKey.toUpperCase()}}`)
  return `${prefix}${mapped}`
}

function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "''")
}

function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function createOsComputerUseHostAdapter(options?: {
  platform?: NodeJS.Platform
  runner?: OsCommandRunner
}): ComputerUseHostAdapter {
  const platform = options?.platform ?? process.platform
  const run = options?.runner ?? defaultOsCommandRunner

  const runPowerShell = async (script: string): Promise<string> => {
    const res = await run('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      script,
    ])
    if (res.exitCode !== 0) {
      throw new Error(
        `PowerShell command failed (exit ${res.exitCode}): ${res.stderr.trim()}`,
      )
    }
    return res.stdout.toString('utf8').trim()
  }

  return {
    platform,

    async getDisplayGeometry(displayId = 0): Promise<DisplayGeometry> {
      if (platform === 'win32') {
        const out = await runPowerShell(
          'Add-Type -AssemblyName System.Windows.Forms; $screens = [System.Windows.Forms.Screen]::AllScreens; $idx = [Math]::Min([Math]::Max(0, ' +
            Math.trunc(displayId) +
            '), $screens.Length - 1); $b = $screens[$idx].Bounds; "$($b.Width),$($b.Height),$($b.X),$($b.Y)"',
        )
        const [w, h, ox, oy] = out.split(',').map(n => Number.parseInt(n, 10))
        return {
          width: Number.isFinite(w) && w! > 0 ? w! : 1920,
          height: Number.isFinite(h) && h! > 0 ? h! : 1080,
          offsetX: Number.isFinite(ox) ? ox! : 0,
          offsetY: Number.isFinite(oy) ? oy! : 0,
          scaleFactor: 1,
          displayId,
        }
      }

      if (platform === 'darwin') {
        const res = await run('osascript', [
          '-l',
          'JavaScript',
          '-e',
          'ObjC.import("AppKit"); const f = $.NSScreen.mainScreen.frame; `${Math.round(f.size.width)},${Math.round(f.size.height)}`',
        ])
        if (res.exitCode === 0) {
          const [w, h] = res.stdout
            .toString('utf8')
            .trim()
            .split(',')
            .map(n => Number.parseInt(n, 10))
          if (w && h) {
            return {
              width: w,
              height: h,
              offsetX: 0,
              offsetY: 0,
              scaleFactor: 1,
              displayId,
            }
          }
        }
        return { width: 1440, height: 900, offsetX: 0, offsetY: 0, displayId }
      }

      // Linux: xdotool getdisplaygeometry
      const res = await run('xdotool', ['getdisplaygeometry'])
      if (res.exitCode === 0) {
        const [w, h] = res.stdout
          .toString('utf8')
          .trim()
          .split(/\s+/)
          .map(n => Number.parseInt(n, 10))
        if (w && h) {
          return {
            width: w,
            height: h,
            offsetX: 0,
            offsetY: 0,
            scaleFactor: 1,
            displayId,
          }
        }
      }
      return { width: 1920, height: 1080, offsetX: 0, offsetY: 0, displayId }
    },

    async captureScreenshot(displayId = 0) {
      const display = await this.getDisplayGeometry(displayId)
      if (platform === 'win32') {
        const b64 = await runPowerShell(
          `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; ` +
            `$bmp = New-Object System.Drawing.Bitmap(${display.width}, ${display.height}); ` +
            `$g = [System.Drawing.Graphics]::FromImage($bmp); ` +
            `$g.CopyFromScreen(${display.offsetX ?? 0}, ${display.offsetY ?? 0}, 0, 0, $bmp.Size); ` +
            `$ms = New-Object System.IO.MemoryStream; ` +
            `$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); ` +
            `$b64 = [Convert]::ToBase64String($ms.ToArray()); ` +
            `$g.Dispose(); $bmp.Dispose(); $ms.Dispose(); Write-Output $b64`,
        )
        return {
          buffer: Buffer.from(b64, 'base64'),
          mediaType: 'image/png' as const,
          display,
        }
      }

      if (platform === 'darwin') {
        const tmpFile = join(
          tmpdir(),
          `copilot-cu-shot-${process.pid}-${Date.now()}.png`,
        )
        try {
          const res = await run('screencapture', ['-x', '-t', 'png', tmpFile])
          if (res.exitCode !== 0) {
            throw new Error(`screencapture failed: ${res.stderr.trim()}`)
          }
          const buffer = await readFile(tmpFile)
          return { buffer, mediaType: 'image/png' as const, display }
        } finally {
          await rm(tmpFile, { force: true }).catch(() => {})
        }
      }

      // Linux: prefer grim (Wayland stdout) then scrot
      const grimRes = await run('grim', ['-t', 'png', '-']).catch(() => null)
      if (grimRes && grimRes.exitCode === 0 && grimRes.stdout.byteLength > 8) {
        return {
          buffer: grimRes.stdout,
          mediaType: 'image/png' as const,
          display,
        }
      }

      const tmpFile = join(
        tmpdir(),
        `copilot-cu-shot-${process.pid}-${Date.now()}.png`,
      )
      try {
        const scrotRes = await run('scrot', ['-o', tmpFile])
        if (scrotRes.exitCode !== 0) {
          throw new Error(`scrot failed: ${scrotRes.stderr.trim()}`)
        }
        const buffer = await readFile(tmpFile)
        return { buffer, mediaType: 'image/png' as const, display }
      } finally {
        await rm(tmpFile, { force: true }).catch(() => {})
      }
    },

    async getCursorPosition(): Promise<{ x: number; y: number }> {
      if (platform === 'win32') {
        const out = await runPowerShell(
          'Add-Type -AssemblyName System.Windows.Forms; $p = [System.Windows.Forms.Cursor]::Position; "$($p.X),$($p.Y)"',
        )
        const [x, y] = out.split(',').map(n => Number.parseInt(n, 10))
        return { x: x ?? 0, y: y ?? 0 }
      }

      if (platform === 'darwin') {
        const cliRes = await run('cliclick', ['p']).catch(() => null)
        if (cliRes && cliRes.exitCode === 0) {
          const [x, y] = cliRes.stdout
            .toString('utf8')
            .trim()
            .split(',')
            .map(n => Number.parseInt(n, 10))
          if (Number.isFinite(x) && Number.isFinite(y)) {
            return { x: x!, y: y! }
          }
        }
        const osaRes = await run('osascript', [
          '-l',
          'JavaScript',
          '-e',
          'ObjC.import("AppKit"); const h = $.NSScreen.mainScreen.frame.size.height; const p = $.NSEvent.mouseLocation; `${Math.round(p.x)},${Math.round(h - p.y)}`',
        ])
        const [x, y] = osaRes.stdout
          .toString('utf8')
          .trim()
          .split(',')
          .map(n => Number.parseInt(n, 10))
        return { x: x ?? 0, y: y ?? 0 }
      }

      const res = await run('xdotool', ['getmouselocation', '--shell'])
      const text = res.stdout.toString('utf8')
      const xm = /^X=(\d+)/m.exec(text)
      const ym = /^Y=(\d+)/m.exec(text)
      return {
        x: xm ? Number.parseInt(xm[1]!, 10) : 0,
        y: ym ? Number.parseInt(ym[1]!, 10) : 0,
      }
    },

    async moveMouse(x: number, y: number): Promise<void> {
      const ix = Math.round(x)
      const iy = Math.round(y)
      if (platform === 'win32') {
        await runPowerShell(
          `${WIN32_USER32_PINVOKE}; [void][CopilotWin32Input]::SetCursorPos(${ix}, ${iy})`,
        )
        return
      }
      if (platform === 'darwin') {
        const cli = await run('cliclick', [`m:${ix},${iy}`]).catch(() => null)
        if (cli && cli.exitCode === 0) return
        await run('osascript', [
          '-l',
          'JavaScript',
          '-e',
          `ObjC.import("CoreGraphics"); const ev = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, {x: ${ix}, y: ${iy}}, 0); $.CGEventPost($.kCGHIDEventTap, ev);`,
        ])
        return
      }
      await run('xdotool', ['mousemove', String(ix), String(iy)])
    },

    async clickMouse(
      button: ComputerUseMouseButton,
      clickCount: 1 | 2 | 3 = 1,
      coords?: { x: number; y: number },
    ): Promise<void> {
      if (platform === 'win32') {
        const [downFlag, upFlag] =
          button === 'right'
            ? [0x0008, 0x0010]
            : button === 'middle'
              ? [0x0020, 0x0040]
              : [0x0002, 0x0004]
        const movePart = coords
          ? `[void][CopilotWin32Input]::SetCursorPos(${Math.round(coords.x)}, ${Math.round(coords.y)}); `
          : ''
        const clicks = Array.from(
          { length: clickCount },
          () =>
            `[CopilotWin32Input]::mouse_event(${downFlag}, 0, 0, 0, [IntPtr]::Zero); [CopilotWin32Input]::mouse_event(${upFlag}, 0, 0, 0, [IntPtr]::Zero);`,
        ).join(' Start-Sleep -Milliseconds 35; ')
        await runPowerShell(`${WIN32_USER32_PINVOKE}; ${movePart}${clicks}`)
        return
      }

      if (platform === 'darwin') {
        const target = coords ?? (await this.getCursorPosition())
        const ix = Math.round(target.x)
        const iy = Math.round(target.y)
        const verb =
          button === 'right'
            ? 'rc'
            : clickCount === 3
              ? 'tc'
              : clickCount === 2
                ? 'dc'
                : 'c'
        const cli = await run('cliclick', [`${verb}:${ix},${iy}`]).catch(
          () => null,
        )
        if (cli && cli.exitCode === 0) return
        await run('osascript', [
          '-e',
          `tell application "System Events" to click at {${ix}, ${iy}}`,
        ])
        return
      }

      const args: string[] = []
      if (coords) {
        args.push(
          'mousemove',
          String(Math.round(coords.x)),
          String(Math.round(coords.y)),
        )
      }
      const btnNum = button === 'middle' ? '2' : button === 'right' ? '3' : '1'
      args.push('click', '--repeat', String(clickCount), btnNum)
      await run('xdotool', args)
    },

    async dragMouse(
      from: { x: number; y: number },
      to: { x: number; y: number },
    ): Promise<void> {
      const fx = Math.round(from.x)
      const fy = Math.round(from.y)
      const tx = Math.round(to.x)
      const ty = Math.round(to.y)

      if (platform === 'win32') {
        await runPowerShell(
          `${WIN32_USER32_PINVOKE}; ` +
            `[void][CopilotWin32Input]::SetCursorPos(${fx}, ${fy}); ` +
            `[CopilotWin32Input]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero); ` +
            `Start-Sleep -Milliseconds 40; ` +
            `[void][CopilotWin32Input]::SetCursorPos(${tx}, ${ty}); ` +
            `Start-Sleep -Milliseconds 40; ` +
            `[CopilotWin32Input]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)`,
        )
        return
      }

      if (platform === 'darwin') {
        const cli = await run('cliclick', [
          `dd:${fx},${fy}`,
          `du:${tx},${ty}`,
        ]).catch(() => null)
        if (cli && cli.exitCode === 0) return
        await this.moveMouse(fx, fy)
        await this.moveMouse(tx, ty)
        return
      }

      await run('xdotool', [
        'mousemove',
        String(fx),
        String(fy),
        'mousedown',
        '1',
        'mousemove',
        String(tx),
        String(ty),
        'mouseup',
        '1',
      ])
    },

    async scrollMouse(
      direction: ComputerUseScrollDirection,
      amount: number,
      coords?: { x: number; y: number },
    ): Promise<void> {
      const steps = Math.max(1, Math.round(amount))
      if (coords) {
        await this.moveMouse(coords.x, coords.y)
      }

      if (platform === 'win32') {
        const isHorizontal = direction === 'left' || direction === 'right'
        const flag = isHorizontal ? 0x01000 : 0x0800
        const delta =
          (direction === 'up' || direction === 'right' ? 1 : -1) * steps * 120
        await runPowerShell(
          `${WIN32_USER32_PINVOKE}; [CopilotWin32Input]::mouse_event(${flag}, 0, 0, ${delta}, [IntPtr]::Zero)`,
        )
        return
      }

      if (platform === 'darwin') {
        const dy = direction === 'up' ? steps : direction === 'down' ? -steps : 0
        const dx =
          direction === 'left' ? steps : direction === 'right' ? -steps : 0
        await run('osascript', [
          '-l',
          'JavaScript',
          '-e',
          `ObjC.import("CoreGraphics"); const ev = $.CGEventCreateScrollWheelEvent(null, 0, 2, ${dy}, ${dx}); $.CGEventPost($.kCGHIDEventTap, ev);`,
        ])
        return
      }

      const btn =
        direction === 'up'
          ? '4'
          : direction === 'down'
            ? '5'
            : direction === 'left'
              ? '6'
              : '7'
      await run('xdotool', ['click', '--repeat', String(steps), btn])
    },

    async typeText(text: string): Promise<void> {
      if (!text) return
      if (platform === 'win32') {
        const escaped = escapePowerShellSingleQuoted(
          escapeSendKeysLiteral(text),
        )
        await runPowerShell(
          `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${escaped}')`,
        )
        return
      }
      if (platform === 'darwin') {
        await run('osascript', [
          '-e',
          `tell application "System Events" to keystroke "${escapeAppleScriptString(text)}"`,
        ])
        return
      }
      await run('xdotool', ['type', '--clearmodifiers', '--delay', '12', '--', text])
    },

    async pressKey(key: string): Promise<void> {
      if (!key) return
      if (platform === 'win32') {
        const mapped = escapePowerShellSingleQuoted(mapKeyToWindowsSendKeys(key))
        await runPowerShell(
          `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${mapped}')`,
        )
        return
      }
      if (platform === 'darwin') {
        const lower = key.trim().toLowerCase()
        const keyCodes: Record<string, number> = {
          escape: 53,
          esc: 53,
          return: 36,
          enter: 36,
          tab: 48,
          space: 49,
          backspace: 51,
          delete: 117,
          left: 123,
          right: 124,
          down: 125,
          up: 126,
        }
        if (keyCodes[lower] !== undefined) {
          await run('osascript', [
            '-e',
            `tell application "System Events" to key code ${keyCodes[lower]}`,
          ])
        } else {
          await run('osascript', [
            '-e',
            `tell application "System Events" to keystroke "${escapeAppleScriptString(key)}"`,
          ])
        }
        return
      }
      await run('xdotool', ['key', '--', key])
    },

    async wait(durationMs: number): Promise<void> {
      const clamped = Math.max(0, Math.min(durationMs, 30_000))
      await new Promise<void>(resolve => setTimeout(resolve, clamped))
    },

    async listWindows(): Promise<WindowInfo[]> {
      if (platform === 'win32') {
        const jsonOut = await runPowerShell(
          'Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ' +
            'Select-Object Id, ProcessName, MainWindowTitle, @{Name="Handle";Expression={$_.MainWindowHandle.ToInt64()}} | ' +
            'ConvertTo-Json -Compress',
        )
        if (!jsonOut) return []
        const parsed = JSON.parse(jsonOut) as
          | Array<Record<string, unknown>>
          | Record<string, unknown>
        const items = Array.isArray(parsed) ? parsed : [parsed]
        return items.map(item => ({
          id: String(item['Handle'] ?? item['Id'] ?? ''),
          title: String(item['MainWindowTitle'] ?? ''),
          appName: String(item['ProcessName'] ?? ''),
          pid: typeof item['Id'] === 'number' ? item['Id'] : undefined,
        }))
      }

      if (platform === 'darwin') {
        const res = await run('osascript', [
          '-l',
          'JavaScript',
          '-e',
          'const se = Application("System Events"); const out = []; for (const p of se.applicationProcesses.whose({backgroundOnly: false})()) { const name = p.name(); const front = p.frontmost(); for (const w of p.windows()) { out.push({ id: `${name}:${w.name()}`, title: w.name(), appName: name, focused: front }); } } JSON.stringify(out);',
        ]).catch(() => null)
        if (res && res.exitCode === 0) {
          try {
            return JSON.parse(res.stdout.toString('utf8')) as WindowInfo[]
          } catch {
            return []
          }
        }
        return []
      }

      const res = await run('wmctrl', ['-lp']).catch(() => null)
      if (!res || res.exitCode !== 0) return []
      return res.stdout
        .toString('utf8')
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean)
        .map(line => {
          const parts = line.split(/\s+/)
          const id = parts[0] ?? ''
          const pid = Number.parseInt(parts[2] ?? '0', 10)
          const title = parts.slice(4).join(' ')
          return {
            id,
            title,
            ...(Number.isFinite(pid) && pid > 0 ? { pid } : {}),
          }
        })
    },

    async focusWindow(target): Promise<WindowInfo | null> {
      const windows = await this.listWindows()
      const match = windows.find(w => {
        if (
          target.windowId !== undefined &&
          w.id === String(target.windowId)
        ) {
          return true
        }
        if (
          target.processName &&
          w.appName?.toLowerCase().includes(target.processName.toLowerCase())
        ) {
          return true
        }
        if (
          target.title &&
          w.title.toLowerCase().includes(target.title.toLowerCase())
        ) {
          return true
        }
        return false
      })
      if (!match) return null

      if (platform === 'win32') {
        const handleNum = Number.parseInt(match.id, 10)
        if (Number.isFinite(handleNum) && handleNum > 0) {
          await runPowerShell(
            `${WIN32_USER32_PINVOKE}; $h = [IntPtr]::new(${handleNum}); [void][CopilotWin32Input]::ShowWindow($h, 9); [void][CopilotWin32Input]::SetForegroundWindow($h)`,
          )
        }
        return { ...match, focused: true }
      }

      if (platform === 'darwin' && match.appName) {
        await run('osascript', [
          '-e',
          `tell application "${escapeAppleScriptString(match.appName)}" to activate`,
        ])
        return { ...match, focused: true }
      }

      await run('wmctrl', ['-ia', match.id]).catch(() =>
        run('xdotool', ['windowactivate', match.id]),
      )
      return { ...match, focused: true }
    },
  }
}

export type MockRecordedOperation =
  | { type: 'captureScreenshot'; displayId?: number }
  | { type: 'moveMouse'; x: number; y: number }
  | {
      type: 'clickMouse'
      button: ComputerUseMouseButton
      clickCount: 1 | 2 | 3
      x: number
      y: number
    }
  | {
      type: 'dragMouse'
      from: { x: number; y: number }
      to: { x: number; y: number }
    }
  | {
      type: 'scrollMouse'
      direction: ComputerUseScrollDirection
      amount: number
      x: number
      y: number
    }
  | { type: 'typeText'; text: string }
  | { type: 'pressKey'; key: string }
  | { type: 'wait'; durationMs: number }
  | { type: 'listWindows' }
  | {
      type: 'focusWindow'
      target: {
        windowId?: string | number
        title?: string
        processName?: string
      }
    }

export interface MockComputerUseHostAdapter extends ComputerUseHostAdapter {
  readonly history: MockRecordedOperation[]
  getState(): {
    display: DisplayGeometry
    cursor: { x: number; y: number }
    windows: WindowInfo[]
    typedTexts: string[]
    pressedKeys: string[]
  }
  setDisplayGeometry(display: DisplayGeometry): void
  setWindows(windows: WindowInfo[]): void
}

export function createMockComputerUseHostAdapter(options?: {
  display?: DisplayGeometry
  initialCursor?: { x: number; y: number }
  windows?: WindowInfo[]
  screenshotBuffer?: Buffer
  onPressKey?: (key: string) => void
}): MockComputerUseHostAdapter {
  let display: DisplayGeometry = options?.display ?? {
    width: 1280,
    height: 800,
    scaleFactor: 1,
    offsetX: 0,
    offsetY: 0,
    displayId: 0,
  }
  let cursor = {
    x: options?.initialCursor?.x ?? 0,
    y: options?.initialCursor?.y ?? 0,
  }
  let windows: WindowInfo[] = options?.windows
    ? options.windows.map(w => ({ ...w }))
    : [
        {
          id: 'win-1',
          title: 'Terminal — copilot-cli',
          appName: 'Terminal',
          pid: 1010,
          focused: true,
        },
        {
          id: 'win-2',
          title: 'Browser — Documentation',
          appName: 'Browser',
          pid: 2020,
          focused: false,
        },
      ]

  const history: MockRecordedOperation[] = []
  const typedTexts: string[] = []
  const pressedKeys: string[] = []
  const screenshotBuffer = options?.screenshotBuffer ?? MOCK_PNG_1X1

  return {
    platform: 'mock',
    history,

    getState() {
      return {
        display: { ...display },
        cursor: { ...cursor },
        windows: windows.map(w => ({ ...w })),
        typedTexts: [...typedTexts],
        pressedKeys: [...pressedKeys],
      }
    },

    setDisplayGeometry(next: DisplayGeometry) {
      display = { ...next }
    },

    setWindows(next: WindowInfo[]) {
      windows = next.map(w => ({ ...w }))
    },

    async getDisplayGeometry(displayId = 0): Promise<DisplayGeometry> {
      return { ...display, displayId }
    },

    async captureScreenshot(displayId = 0) {
      history.push({ type: 'captureScreenshot', displayId })
      return {
        buffer: Buffer.from(screenshotBuffer),
        mediaType: 'image/png' as const,
        display: { ...display, displayId },
      }
    },

    async getCursorPosition() {
      return { ...cursor }
    },

    async moveMouse(x: number, y: number) {
      cursor = { x: Math.round(x), y: Math.round(y) }
      history.push({ type: 'moveMouse', x: cursor.x, y: cursor.y })
    },

    async clickMouse(button, clickCount = 1, coords) {
      if (coords) {
        cursor = { x: Math.round(coords.x), y: Math.round(coords.y) }
      }
      history.push({
        type: 'clickMouse',
        button,
        clickCount,
        x: cursor.x,
        y: cursor.y,
      })
    },

    async dragMouse(from, to) {
      const roundedFrom = { x: Math.round(from.x), y: Math.round(from.y) }
      const roundedTo = { x: Math.round(to.x), y: Math.round(to.y) }
      cursor = { ...roundedTo }
      history.push({ type: 'dragMouse', from: roundedFrom, to: roundedTo })
    },

    async scrollMouse(direction, amount, coords) {
      if (coords) {
        cursor = { x: Math.round(coords.x), y: Math.round(coords.y) }
      }
      history.push({
        type: 'scrollMouse',
        direction,
        amount,
        x: cursor.x,
        y: cursor.y,
      })
    },

    async typeText(text: string) {
      typedTexts.push(text)
      history.push({ type: 'typeText', text })
    },

    async pressKey(key: string) {
      pressedKeys.push(key)
      history.push({ type: 'pressKey', key })
      options?.onPressKey?.(key)
    },

    async wait(durationMs: number) {
      history.push({ type: 'wait', durationMs })
      if (durationMs > 0) {
        await new Promise<void>(resolve =>
          setTimeout(resolve, Math.min(durationMs, 50)),
        )
      }
    },

    async listWindows() {
      history.push({ type: 'listWindows' })
      return windows.map(w => ({ ...w }))
    },

    async focusWindow(target) {
      history.push({ type: 'focusWindow', target })
      const idx = windows.findIndex(w => {
        if (
          target.windowId !== undefined &&
          w.id === String(target.windowId)
        ) {
          return true
        }
        if (
          target.processName &&
          w.appName?.toLowerCase().includes(target.processName.toLowerCase())
        ) {
          return true
        }
        if (
          target.title &&
          w.title.toLowerCase().includes(target.title.toLowerCase())
        ) {
          return true
        }
        return false
      })
      if (idx === -1) return null
      windows = windows.map((w, i) => ({ ...w, focused: i === idx }))
      return { ...windows[idx]! }
    },
  }
}
