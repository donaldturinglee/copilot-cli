import React, { forwardRef } from 'react'
import { Box, type BoxProps } from '../../ink/components/box.js'
import type { DOMElement } from '../../ink/dom.js'
import type { ColorValue } from '../../ink/styles.js'
import { resolveThemeColor } from './color.js'
import { useTheme } from './theme_provider.js'

export type ThemedBoxProps = BoxProps

export const ThemedBox = forwardRef<DOMElement, ThemedBoxProps>(
  function ThemedBox(
    {
      borderColor,
      borderTopColor,
      borderBottomColor,
      borderLeftColor,
      borderRightColor,
      backgroundColor,
      children,
      ...rest
    },
    ref,
  ): React.ReactNode {
    const [themeName] = useTheme()
    return (
      <Box
        ref={ref}
        {...rest}
        borderColor={resolveThemeColor(borderColor, themeName) as ColorValue}
        borderTopColor={
          resolveThemeColor(borderTopColor, themeName) as ColorValue
        }
        borderBottomColor={
          resolveThemeColor(borderBottomColor, themeName) as ColorValue
        }
        borderLeftColor={
          resolveThemeColor(borderLeftColor, themeName) as ColorValue
        }
        borderRightColor={
          resolveThemeColor(borderRightColor, themeName) as ColorValue
        }
        backgroundColor={
          resolveThemeColor(backgroundColor, themeName) as ColorValue
        }
      >
        {children}
      </Box>
    )
  },
)
