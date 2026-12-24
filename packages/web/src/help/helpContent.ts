import { HELP_WORDS } from './helpWords'
import type { HelpContent } from './helpModel'
import { MAP_HELP } from './mapHelp'
import { RACK_HELP } from './rackHelp'
import { SITE_HELP } from './siteHelp'

export const HELP_CONTENT: HelpContent = {
  topics: { map: MAP_HELP, site: SITE_HELP, rack: RACK_HELP },
  words: HELP_WORDS,
}

/** Bold tokens that name keys on the keyboard rather than on-screen labels. */
export const KEY_NAMES: string[] = ['R', 'Esc', 'Enter', 'Shift', 'Cmd', 'Ctrl', 'Tab', 'Space', '↑', '↓']
