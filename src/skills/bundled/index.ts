/**
 * Initializes all built-in vendor-neutral bundled skills at CLI startup.
 */

import {
  getBundledSkillCommands,
  registerBundledSkill,
} from '../bundled_skills.js'
import { batchBundledSkill } from './batch.js'
import { debugBundledSkill } from './debug.js'
import { keybindingsBundledSkill } from './keybindings.js'
import { loopBundledSkill } from './loop.js'
import { loremIpsumBundledSkill } from './lorem_ipsum.js'
import { rememberBundledSkill } from './remember.js'
import { simplifyBundledSkill } from './simplify.js'
import { skillifyBundledSkill } from './skillify.js'
import { stuckBundledSkill } from './stuck.js'
import { updateConfigBundledSkill } from './update_config.js'
import { verifyBundledSkill } from './verify.js'

export { getBundledSkillCommands }

let initialized = false

/**
 * Registers all vendor-neutral bundled skills idempotently.
 */
export function initBundledSkills(): void {
  if (initialized) {
    return
  }
  initialized = true

  registerBundledSkill(updateConfigBundledSkill)
  registerBundledSkill(keybindingsBundledSkill)
  registerBundledSkill(verifyBundledSkill)
  registerBundledSkill(debugBundledSkill)
  registerBundledSkill(loremIpsumBundledSkill)
  registerBundledSkill(skillifyBundledSkill)
  registerBundledSkill(rememberBundledSkill)
  registerBundledSkill(simplifyBundledSkill)
  registerBundledSkill(batchBundledSkill)
  registerBundledSkill(stuckBundledSkill)
  registerBundledSkill(loopBundledSkill)
}

export function resetBundledSkillsInitForTesting(): void {
  initialized = false
}
