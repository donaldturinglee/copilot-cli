import { type ChildProcess, spawn } from 'child_process'
import { readFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { parseImageDimensions } from '../../native/image_processor/index.js'

export type ClipboardImagePayload = {
  buffer: Buffer
  mediaType: 'image/png'
  width?: number
  height?: number
}

function runCommandCapture(
  command: string,
  args: readonly string[],
  timeoutMs = 5_000,
): Promise<{ stdout: Buffer; exitCode: number }> {
  return new Promise(resolve => {
    let settled = false
    let child: ChildProcess
    try {
      child = spawn(command, [...args], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      })
    } catch {
      resolve({ stdout: Buffer.alloc(0), exitCode: 1 })
      return
    }

    const chunks: Buffer[] = []
    const finish = (exitCode: number) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve({ stdout: Buffer.concat(chunks), exitCode })
      }
    }

    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // Ignore
      }
      finish(1)
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    child.on('error', () => finish(1))
    child.on('close', code => finish(code ?? 1))
  })
}

async function defaultHasClipboardImage(): Promise<boolean> {
  if (process.platform === 'win32') {
    const res = await runCommandCapture('powershell', [
      '-NoProfile',
      '-STA',
      '-NonInteractive',
      '-Command',
      '$img = Get-Clipboard -Format Image -ErrorAction SilentlyContinue; if ($null -ne $img) { Write-Output "1"; $img.Dispose() } else { Write-Output "0" }',
    ])
    return res.exitCode === 0 && res.stdout.toString('utf8').trim() === '1'
  }

  if (process.platform === 'darwin') {
    const res = await runCommandCapture('osascript', ['-e', 'clipboard info'])
    if (res.exitCode !== 0) return false
    const info = res.stdout.toString('utf8')
    return (
      info.includes('«class PNGf»') ||
      info.includes('TIFF picture') ||
      info.includes('JPEG picture')
    )
  }

  // Linux: check Wayland (wl-paste) then X11 (xclip)
  if (process.env.WAYLAND_DISPLAY) {
    const wl = await runCommandCapture('wl-paste', ['--list-types'])
    if (wl.exitCode === 0 && wl.stdout.toString('utf8').includes('image/png')) {
      return true
    }
  }
  const xclip = await runCommandCapture('xclip', [
    '-selection',
    'clipboard',
    '-t',
    'TARGETS',
    '-o',
  ])
  return (
    xclip.exitCode === 0 &&
    xclip.stdout.toString('utf8').includes('image/png')
  )
}

async function defaultReadClipboardImageBuffer(): Promise<Buffer | null> {
  if (process.platform === 'win32') {
    const res = await runCommandCapture('powershell', [
      '-NoProfile',
      '-STA',
      '-NonInteractive',
      '-Command',
      'Add-Type -AssemblyName System.Drawing; $img = Get-Clipboard -Format Image -ErrorAction SilentlyContinue; if ($null -ne $img) { $ms = New-Object System.IO.MemoryStream; $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); [Convert]::ToBase64String($ms.ToArray()); $ms.Dispose(); $img.Dispose() }',
    ])
    if (res.exitCode !== 0) return null
    const b64 = res.stdout.toString('utf8').trim()
    if (!b64) return null
    return Buffer.from(b64, 'base64')
  }

  if (process.platform === 'darwin') {
    const pngPaste = await runCommandCapture('pngpaste', ['-'])
    if (pngPaste.exitCode === 0 && pngPaste.stdout.byteLength > 8) {
      return pngPaste.stdout
    }
    const tmpOut = join(
      tmpdir(),
      `copilot-clip-${process.pid}-${Date.now()}.png`,
    )
    try {
      const escaped = tmpOut.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      const script =
        `set pngData to the clipboard as «class PNGf»\n` +
        `set fp to open for access POSIX file "${escaped}" with write permission\n` +
        `set eof fp to 0\n` +
        `write pngData to fp\n` +
        `close access fp`
      const osa = await runCommandCapture('osascript', ['-e', script])
      if (osa.exitCode !== 0) return null
      return await readFile(tmpOut)
    } catch {
      return null
    } finally {
      await rm(tmpOut, { force: true }).catch(() => {})
    }
  }

  if (process.env.WAYLAND_DISPLAY) {
    const wl = await runCommandCapture('wl-paste', ['--type', 'image/png'])
    if (wl.exitCode === 0 && wl.stdout.byteLength > 8) {
      return wl.stdout
    }
  }
  const xclip = await runCommandCapture('xclip', [
    '-selection',
    'clipboard',
    '-t',
    'image/png',
    '-o',
  ])
  if (xclip.exitCode === 0 && xclip.stdout.byteLength > 8) {
    return xclip.stdout
  }
  return null
}

export async function hasClipboardImage(
  runnerOverride?: () => Promise<boolean>,
): Promise<boolean> {
  try {
    if (runnerOverride) {
      return await runnerOverride()
    }
    return await defaultHasClipboardImage()
  } catch {
    return false
  }
}

export async function readClipboardImagePng(
  runnerOverride?: () => Promise<Buffer | null>,
): Promise<ClipboardImagePayload | null> {
  try {
    const buffer = runnerOverride
      ? await runnerOverride()
      : await defaultReadClipboardImageBuffer()
    if (!buffer || buffer.byteLength < 8) {
      return null
    }
    const dims = parseImageDimensions(buffer)
    return {
      buffer,
      mediaType: 'image/png',
      ...(dims ? { width: dims.width, height: dims.height } : {}),
    }
  } catch {
    return null
  }
}
