import React, { useContext, useMemo, useState } from 'react'
import { ActiveTextInputContext } from '../../hooks/use_text_input.js'
import { Box } from '../../ink/components/box.js'
import { useKeybindings } from '../../keybindings/use_keybinding.js'
import type { ThemeColorKey } from './color.js'
import { ThemedText } from './themed_text.js'

export type TabProps = {
  id: string
  title: string
  children: React.ReactNode
}

export function Tab({ children }: TabProps): React.ReactNode {
  return <Box flexDirection="column">{children}</Box>
}

export type TabsProps = {
  title?: string
  color?: ThemeColorKey
  banner?: React.ReactNode
  defaultTabId?: string
  defaultTab?: string
  activeTabId?: string
  selectedTab?: string
  onTabChange?: (tabId: string) => void
  isActive?: boolean
  children: React.ReactNode
}

export function Tabs({
  title,
  color,
  banner,
  defaultTabId,
  defaultTab,
  activeTabId,
  selectedTab,
  onTabChange,
  isActive = true,
  children,
}: TabsProps): React.ReactNode {
  const tabs = React.Children.toArray(children).filter(
    (child): child is React.ReactElement<TabProps> =>
      React.isValidElement<TabProps>(child),
  )

  const parentTextInputRegistry = useContext(ActiveTextInputContext)
  const [activeTextInputCount, setActiveTextInputCount] = useState(0)

  const registry = useMemo(
    () => ({
      register: () => {
        setActiveTextInputCount(c => c + 1)
        const unsubParent = parentTextInputRegistry?.register()
        return () => {
          setActiveTextInputCount(c => Math.max(0, c - 1))
          unsubParent?.()
        }
      },
    }),
    [parentTextInputRegistry],
  )

  const [internalId, setInternalId] = useState<string>(
    () => defaultTabId ?? defaultTab ?? tabs[0]?.props.id ?? '',
  )
  const currentId = activeTabId ?? selectedTab ?? internalId
  const currentIdx = Math.max(
    0,
    tabs.findIndex(t => t.props.id === currentId),
  )

  const selectIndex = (idx: number): void => {
    if (tabs.length === 0) return
    const wrapped = (idx + tabs.length) % tabs.length
    const nextTab = tabs[wrapped]
    if (!nextTab) return
    setInternalId(nextTab.props.id)
    onTabChange?.(nextTab.props.id)
  }

  useKeybindings(
    {
      'tabs:next': () => selectIndex(currentIdx + 1),
      'tabs:previous': () => selectIndex(currentIdx - 1),
    },
    { context: 'Tabs', isActive: isActive && activeTextInputCount === 0 },
  )

  const activeTab = tabs[currentIdx]

  return (
    <ActiveTextInputContext.Provider value={registry}>
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          {title ? (
            <ThemedText bold color={color ?? 'permission'}>
              {title}{' '}
            </ThemedText>
          ) : null}
          {tabs.map((tab, idx) => {
            const selected = idx === currentIdx
            return (
              <ThemedText
                key={tab.props.id}
                bold={selected}
                backgroundColor={selected && color ? color : undefined}
                color={
                  selected
                    ? color
                      ? 'inverseText'
                      : 'suggestion'
                    : 'inactive'
                }
                inverse={selected && !color}
              >
                {` ${tab.props.title} `}
              </ThemedText>
            )
          })}
        </Box>
        {banner ?? null}
        {activeTab ?? null}
      </Box>
    </ActiveTextInputContext.Provider>
  )
}
