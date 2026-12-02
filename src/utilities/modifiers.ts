export type ModifierKeyState = {
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
}

const IDLE_MODIFIERS: ModifierKeyState = Object.freeze({
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
})

let modifierPollerOverride: (() => ModifierKeyState) | null = null

export function setModifierPollerForTesting(
  poller: (() => ModifierKeyState) | null,
): void {
  modifierPollerOverride = poller
}

export function pollModifierKeys(): ModifierKeyState {
  if (modifierPollerOverride) {
    return modifierPollerOverride()
  }
  return IDLE_MODIFIERS
}
